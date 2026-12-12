import { execFileSync } from "node:child_process";
import { hostname, platform, userInfo } from "node:os";

/** Where a machine's display name can come from. Each source may fail or be empty. */
export type MachineNameSources = {
  /** The name the owner gave the machine, where the OS keeps one (macOS ComputerName). */
  computerName: () => string | undefined;
  hostname: () => string;
  username: () => string | undefined;
};

/**
 * Six hex pairs joined by `:` or `-`. A DHCP server that hands out no name
 * leaves macOS with a hostname like `Unknown_76:45:47:2e:54:09`, which is a
 * hardware identifier rather than a name, and is never shown.
 */
const MAC_ADDRESS = /(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}/i;

/** A name for this machine, for the approval screen and the key's label. */
export function machineName(sources: MachineNameSources = systemSources()): string {
  const given = clean(sources.computerName());
  if (given) return given;
  const host = clean(sources.hostname().replace(/\.local$/i, ""));
  if (host && host.toLowerCase() !== "localhost") return host;
  const user = clean(sources.username());
  return user ? `${user}'s machine` : "this machine";
}

/** A usable name, or undefined for an empty one or one carrying a MAC address. */
function clean(name: string | undefined): string | undefined {
  const trimmed = name?.trim();
  if (!trimmed || MAC_ADDRESS.test(trimmed)) return undefined;
  return trimmed;
}

function systemSources(): MachineNameSources {
  return {
    computerName: () => (platform() === "darwin" ? macComputerName() : undefined),
    hostname,
    username: () => {
      try {
        return userInfo().username;
      } catch {
        return undefined;
      }
    },
  };
}

/** `scutil --get ComputerName`, or undefined when it is unset or cannot run. */
function macComputerName(): string | undefined {
  try {
    return execFileSync("scutil", ["--get", "ComputerName"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2_000,
    });
  } catch {
    return undefined;
  }
}
