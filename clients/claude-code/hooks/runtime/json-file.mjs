// @ts-check
/**
 * JSON files that several hook processes update at once.
 *
 * An update holds an exclusive lock file beside the target while it reads,
 * changes and writes it, so no concurrent update is lost. Every write lands
 * atomically (temporary file, fsync, rename): a reader sees the old file or
 * the new one, never a torn one.
 *
 * A hook waits at most `LOCK_WAIT_MS` for the lock. When it cannot take the
 * lock in time the update is not made and the caller is told `"busy"`. A lock
 * older than `LOCK_STALE_MS` was left by a process that died holding it, and
 * is taken over.
 */

import { randomBytes } from "node:crypto";
import {
  closeSync,
  fstatSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";

export const LOCK_WAIT_MS = 200;
export const LOCK_STALE_MS = 5000;
const POLL_MIN_MS = 2;
const POLL_JITTER_MS = 4;

const sleeper = new Int32Array(new SharedArrayBuffer(4));

/** @param {number} ms */
function sleep(ms) {
  Atomics.wait(sleeper, 0, 0, ms);
}

/**
 * The parsed file; `undefined` when it is missing or not JSON.
 * @param {string} path
 * @returns {any}
 */
export function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Replace the file with `value`, atomically and with mode 0600.
 * @param {string} path
 * @param {unknown} value
 */
export function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, JSON.stringify(value));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // Never created.
    }
    throw e;
  }
}

/**
 * Read, change and write the file under its lock. `change` receives the
 * current content (`undefined` when there is none) and returns the new
 * content, or `undefined` to leave the file as it is.
 * @param {string} path
 * @param {(current: any) => unknown} change
 * @param {{ waitMs?: number, staleMs?: number }} [options]
 * @returns {"written" | "unchanged" | "busy"}
 */
export function updateJsonFile(path, change, options = {}) {
  const release = acquire(
    `${path}.lock`,
    options.waitMs ?? LOCK_WAIT_MS,
    options.staleMs ?? LOCK_STALE_MS,
  );
  if (!release) return "busy";
  try {
    const next = change(readJsonFile(path));
    if (next === undefined) return "unchanged";
    writeJsonAtomic(path, next);
    return "written";
  } finally {
    release();
  }
}

/**
 * Take the lock within `waitMs`; returns its release, or undefined.
 * Release removes the lock only while it is still this holder's.
 * @param {string} lock
 * @param {number} waitMs
 * @param {number} staleMs
 * @returns {(() => void) | undefined}
 */
function acquire(lock, waitMs, staleMs) {
  mkdirSync(dirname(lock), { recursive: true });
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(lock, "wx", 0o600);
      const { ino } = fstatSync(fd);
      closeSync(fd);
      return () => {
        try {
          if (statSync(lock).ino === ino) unlinkSync(lock);
        } catch {
          // Already taken over as stale.
        }
      };
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== "EEXIST") throw e;
    }
    const tookOver = takeOverStale(lock, staleMs);
    if (Date.now() >= deadline) return undefined;
    if (!tookOver) sleep(POLL_MIN_MS + Math.random() * POLL_JITTER_MS);
  }
}

/**
 * Remove a lock older than `staleMs`. True when the lock is gone or was
 * moved aside, so taking it is worth another try at once. A lock that turns
 * out to be a live holder's when moved aside is put back.
 * @param {string} lock
 * @param {number} staleMs
 */
function takeOverStale(lock, staleMs) {
  let seen;
  try {
    seen = statSync(lock);
  } catch {
    return true;
  }
  if (Date.now() - seen.mtimeMs <= staleMs) return false;
  const aside = `${lock}.${process.pid}.${randomBytes(4).toString("hex")}.stale`;
  try {
    renameSync(lock, aside);
  } catch {
    return true;
  }
  try {
    if (statSync(aside).ino !== seen.ino) linkSync(aside, lock);
  } catch {
    // Another process holds a new lock already.
  }
  try {
    unlinkSync(aside);
  } catch {
    // Already removed.
  }
  return true;
}
