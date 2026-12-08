// @ts-check
/**
 * The local project registry, `<data>/projects.json`: which space each
 * repository or folder on this machine uses.
 *
 * A git repository is keyed by its common git dir, so every worktree of it
 * shares one entry and a later remote rename keeps the space it started with.
 * A folder outside git is keyed by its absolute path and gets a random space
 * the first time something is stored for it. The registry holds at most
 * `MAX_ENTRIES` projects; the least recently created are dropped first.
 *
 * The registry is a cache of derivable answers, except a local space. When
 * another hook holds the registry past the lock wait, a change is not
 * recorded: a derived space is derived again next time, a local space is
 * claimed again, and a pin offer is not made.
 */

import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { readJsonFile, updateJsonFile } from "./json-file.mjs";

export const MAX_ENTRIES = 2000;

/**
 * @typedef {object} RegistryEntry
 * @property {string} space
 * @property {"remote" | "commit" | "local"} source
 * @property {number} createdAt     epoch ms
 * @property {boolean} pinOffered   the user has been offered to pin this space
 */

/** @param {string} dataDir */
function registryPath(dataDir) {
  return join(dataDir, "projects.json");
}

/**
 * @param {any} raw  the registry file's content
 * @returns {Record<string, RegistryEntry>}
 */
function entriesOf(raw) {
  /** @type {Record<string, RegistryEntry>} */
  const out = {};
  for (const [key, e] of Object.entries(raw?.projects ?? {})) {
    const v = /** @type {any} */ (e);
    if (typeof v?.space !== "string") continue;
    out[key] = {
      space: v.space,
      source: v.source === "remote" || v.source === "commit" ? v.source : "local",
      createdAt: Number(v.createdAt) || 0,
      pinOffered: v.pinOffered === true,
    };
  }
  return out;
}

/**
 * Change the registry under its lock. `change` returns false to leave it as
 * it is; past the bound, the oldest entries go.
 * @param {string} dataDir
 * @param {(projects: Record<string, RegistryEntry>) => boolean} change
 * @returns {"written" | "unchanged" | "busy" | "failed"}
 */
function updateAll(dataDir, change) {
  try {
    return updateJsonFile(registryPath(dataDir), (raw) => {
      const projects = entriesOf(raw);
      if (!change(projects)) return undefined;
      const entries = Object.entries(projects).sort(
        (a, b) => a[1].createdAt - b[1].createdAt,
      );
      return {
        projects: Object.fromEntries(
          entries.slice(Math.max(0, entries.length - MAX_ENTRIES)),
        ),
      };
    });
  } catch {
    return "failed";
  }
}

/**
 * @param {string} dataDir
 * @param {string} key
 * @returns {RegistryEntry | undefined}
 */
export function lookupProject(dataDir, key) {
  return entriesOf(readJsonFile(registryPath(dataDir)))[key];
}

/**
 * Record `space` for `key` unless an entry exists; returns the entry in force.
 * @param {string} dataDir
 * @param {string} key
 * @param {string} space
 * @param {RegistryEntry["source"]} source
 * @param {number} now
 * @returns {RegistryEntry}
 */
export function recordProject(dataDir, key, space, source, now) {
  /** @type {RegistryEntry} */
  let entry = { space, source, createdAt: now, pinOffered: false };
  updateAll(dataDir, (projects) => {
    const known = projects[key];
    if (known) {
      entry = known;
      return false;
    }
    projects[key] = entry;
    return true;
  });
  return entry;
}

/**
 * The space of a folder outside git, created with a random slug on first use.
 * @param {string} dataDir
 * @param {string} key
 * @param {string} name   a readable slug prefix
 * @param {number} now
 */
export function claimLocalSpace(dataDir, key, name, now) {
  const space = `${name}-${randomBytes(6).toString("hex")}`;
  return recordProject(dataDir, key, space, "local", now).space;
}

/**
 * Mark the pin offer for `key` as made; true only the first time.
 * @param {string} dataDir
 * @param {string} key
 */
export function takePinOffer(dataDir, key) {
  let offer = false;
  const outcome = updateAll(dataDir, (projects) => {
    const entry = projects[key];
    if (!entry || entry.pinOffered) return false;
    entry.pinOffered = true;
    offer = true;
    return true;
  });
  return offer && outcome === "written";
}
