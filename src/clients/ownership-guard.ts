import { spawnSync } from "node:child_process";
import { constants, closeSync, fstatSync, openSync } from "node:fs";
import { join } from "node:path";

const HELPER_OK = 0;
const HELPER_BUSY = 75;
const UNIX_HELPER_TIMEOUT_MS = 5_000;
const WINDOWS_HELPER_TIMEOUT_MS = 15_000;

export class OwnershipGuardBusy extends Error {}

function checkHelper(result: { error?: Error; status: number | null }): void {
  if (result.error) throw result.error;
  if (result.status === HELPER_BUSY) throw new OwnershipGuardBusy();
  if (result.status !== HELPER_OK)
    throw new Error("Could not lock installation ownership");
}

function acquireUnixGuard(path: string, platform: "darwin" | "linux"): () => void {
  // All writers lock the same inode. The writer's descriptor holds the lock until release or death.
  const fd = openSync(
    path,
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600,
  );
  try {
    if (!fstatSync(fd).isFile()) throw new Error("Ownership lock is not a regular file");
    const mac = platform === "darwin";
    checkHelper(
      spawnSync(
        mac ? "/usr/bin/perl" : "/usr/bin/flock",
        mac
          ? [
              "-MFcntl=:flock",
              "-MErrno=EWOULDBLOCK",
              "-e",
              `flock(STDIN, LOCK_EX | LOCK_NB) and exit ${HELPER_OK}; exit($! == EWOULDBLOCK ? ${HELPER_BUSY} : 1);`,
            ]
          : ["-x", "-n", "-E", String(HELPER_BUSY), "0"],
        { stdio: [fd, "ignore", "pipe"], timeout: UNIX_HELPER_TIMEOUT_MS },
      ),
    );
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  return () => closeSync(fd);
}

// The Windows helper transfers a non-inheritable exclusive file handle into the writer.
// The writer's handle holds the lock through helper exit and closes on release or writer death.
const WINDOWS_HELPER = Buffer.from(
  String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class OwnershipGuard {
    private const uint ReadWrite = 0xC0000000;
    private const uint OpenAlways = 4;
    private const uint OpenReparsePoint = 0x00200000;
    private const int AttributeTagInfo = 9;
    private const uint ReparsePoint = 0x400;
    private const int SharingViolation = 32;
    private const int CloseSource = 1;
    private const int SameAccess = 2;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string name, uint access, uint share,
        IntPtr security, uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int infoClass,
        out ulong info, uint size);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr source,
        IntPtr targetProcess, out IntPtr target, uint access, bool inherit, int options);

    [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "DuplicateHandle")]
    private static extern bool CloseRemoteHandle(IntPtr sourceProcess, IntPtr source,
        IntPtr targetProcess, IntPtr target, uint access, bool inherit, int options);

    public static int Run(int pid, string path, long releaseHandle) {
        using (var writer = Process.GetProcessById(pid))
        using (var helper = Process.GetCurrentProcess()) {
            IntPtr writerHandle = writer.Handle;
            if (writer.StartTime >= helper.StartTime || writer.HasExited)
                throw new InvalidOperationException("Ownership writer exited");

            if (releaseHandle != 0) {
                if (!CloseRemoteHandle(writerHandle, new IntPtr(releaseHandle), IntPtr.Zero,
                    IntPtr.Zero, 0, false, CloseSource))
                    throw new Win32Exception();
                return ${HELPER_OK};
            }

            using (var file = CreateFile(path, ReadWrite, 0, IntPtr.Zero, OpenAlways,
                OpenReparsePoint, IntPtr.Zero)) {
                if (file.IsInvalid) {
                    int error = Marshal.GetLastWin32Error();
                    if (error == SharingViolation) return ${HELPER_BUSY};
                    throw new Win32Exception(error);
                }
                ulong info;
                if (!GetFileInformationByHandleEx(file, AttributeTagInfo, out info, sizeof(ulong)))
                    throw new Win32Exception();
                if ((info & ReparsePoint) != 0)
                    throw new InvalidOperationException("Ownership lock is a reparse point");

                IntPtr held;
                if (!DuplicateHandle(GetCurrentProcess(), file.DangerousGetHandle(), writerHandle,
                    out held, 0, false, SameAccess))
                    throw new Win32Exception();
                Console.WriteLine(held.ToInt64());
                return ${HELPER_OK};
            }
        }
    }
}
'@
$status = [OwnershipGuard]::Run($request.pid, $request.path, $request.releaseHandle)
exit $status
`,
  "utf16le",
).toString("base64");

function acquireWindowsGuard(path: string): () => void {
  const windows = process.env.SystemRoot;
  if (!windows) throw new Error("Windows system directory is unavailable");
  const powershell = join(
    windows,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const run = (releaseHandle: number) => {
    const result = spawnSync(
      powershell,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", WINDOWS_HELPER],
      {
        input: JSON.stringify({ pid: process.pid, path, releaseHandle }),
        encoding: "utf8",
        windowsHide: true,
        timeout: WINDOWS_HELPER_TIMEOUT_MS,
      },
    );
    checkHelper(result);
    return result.stdout.trim();
  };
  const handle = Number(run(0));
  if (!Number.isSafeInteger(handle) || handle <= 0) {
    throw new Error("Invalid installation ownership handle");
  }
  return () => {
    run(handle);
  };
}

export function acquireOwnershipGuard(path: string): () => void {
  const platform = process.platform;
  if (platform === "win32") return acquireWindowsGuard(path);
  if (platform === "darwin" || platform === "linux")
    return acquireUnixGuard(path, platform);
  throw new Error("Installation ownership guard is unavailable on this platform");
}
