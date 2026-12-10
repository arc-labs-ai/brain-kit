import { randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

function replacementPath(path: string): string {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry || entry.isFile()) return path;

  if (entry.isSymbolicLink()) {
    const resolved = realpathSync(path);
    if (statSync(resolved).isFile()) return resolved;
  }

  throw Object.assign(new Error(`Config destination is not a regular file: ${path}`), {
    code: "EINVAL",
  });
}

function withCleanup<T>(run: () => T, cleanup: () => void): T {
  let failed = false;
  try {
    return run();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (!failed) {
      cleanup();
    } else {
      try {
        cleanup();
      } catch {
        // Preserve the originating error and code if cleanup also fails.
      }
    }
  }
}

function publishNew(temp: string, destination: string): boolean {
  try {
    linkSync(temp, destination);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/** Publish a complete owner-only file. Directory sync errors can follow publication. */
export function writeOwnerOnly(
  path: string,
  contents: string,
  publication: "replace" | "create" = "replace",
): boolean {
  const destination = publication === "replace" ? replacementPath(path) : path;
  const parent = dirname(destination);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const temp = join(parent, `.${basename(destination)}.brain-tmp-${randomUUID()}`);
  const fd = openSync(temp, "wx", 0o600);
  let ownsTemp = true;

  const published = withCleanup(
    () => {
      withCleanup(
        () => {
          writeFileSync(fd, contents, "utf8");
          if (process.platform !== "win32") fchmodSync(fd, 0o600);
          fsyncSync(fd);
        },
        () => closeSync(fd),
      );

      if (publication === "create") return publishNew(temp, destination);
      renameSync(temp, destination);
      ownsTemp = false;
      return true;
    },
    () => {
      if (ownsTemp) unlinkSync(temp);
    },
  );

  if (process.platform !== "win32") {
    const directory = openSync(parent, "r");
    withCleanup(
      () => fsyncSync(directory),
      () => closeSync(directory),
    );
  }
  return published;
}
