// @ts-check
/**
 * Where the memory module's local files live under `<data>/memory/`, and
 * their pruning.
 */

import { createHash } from "node:crypto";
import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

/** @param {string} s */
export function sha256(s) {
  return createHash("sha256").update(s).digest("hex");
}

/**
 * The file for one record kind and owner: `<data>/memory/<kind>/<id>.json`,
 * where `id` is a hash of `owner` so any project or session name is a safe
 * file name.
 * @param {string} dataDir
 * @param {string} kind
 * @param {string} owner
 */
export function recordPath(dataDir, kind, owner) {
  return join(dataDir, "memory", kind, `${sha256(owner).slice(0, 32)}.json`);
}

/**
 * Remove the files of one record kind untouched for longer than `ttlMs`.
 * @param {string} dataDir
 * @param {string} kind
 * @param {number} ttlMs
 * @param {number} now
 */
export function pruneRecords(dataDir, kind, ttlMs, now) {
  const dir = join(dataDir, "memory", kind);
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    try {
      const p = join(dir, name);
      if (now - statSync(p).mtimeMs > ttlMs) unlinkSync(p);
    } catch {
      // Raced with another hook.
    }
  }
}
