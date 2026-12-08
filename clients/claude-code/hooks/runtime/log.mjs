// @ts-check
/**
 * The hooks' log: `hooks.log` under the plugin data directory.
 *
 * Hooks never write diagnostics to stdout or stderr — stdout is Claude's
 * context and a non-zero exit shows a notice in the session. Errors are
 * always logged; steps only with `BRAIN_HOOKS_DEBUG=1`. Every line passes
 * through redaction, and the file rotates once it passes 512 KiB.
 */

import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { redact } from "../safety/index.mjs";

const MAX_BYTES = 512 * 1024;

/**
 * @typedef {object} Logger
 * @property {(msg: string, fields?: Record<string, unknown>) => void} debug
 * @property {(msg: string, fields?: Record<string, unknown>) => void} error
 */

/**
 * @param {string} dataDir
 * @param {boolean} debug
 * @param {string} event
 * @returns {Logger}
 */
export function createLogger(dataDir, debug, event) {
  const file = join(dataDir, "hooks.log");
  /**
   * @param {string} level
   * @param {string} msg
   * @param {Record<string, unknown>} [fields]
   */
  const write = (level, msg, fields) => {
    try {
      mkdirSync(dataDir, { recursive: true });
      try {
        if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`);
      } catch {
        // No file yet.
      }
      const line = JSON.stringify({
        ts: new Date().toISOString(),
        level,
        event,
        pid: process.pid,
        msg,
        ...fields,
      });
      appendFileSync(file, `${redact(line)}\n`, { mode: 0o600 });
    } catch {
      // Logging must never break a hook.
    }
  };
  return {
    debug: (msg, fields) => {
      if (debug) write("debug", msg, fields);
    },
    error: (msg, fields) => write("error", msg, fields),
  };
}

/** A logger that writes nothing, for tests. */
export const silentLogger = /** @type {Logger} */ ({ debug() {}, error() {} });
