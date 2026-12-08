// @ts-check
/**
 * Dispatch one hook invocation. Fails open: whatever goes wrong — no key,
 * bad stdin, Brain down, a bug — the result is "" and the cause is logged.
 */

import { createLogger } from "../runtime/index.mjs";
import { onSessionCheckpoint, runDistillJob } from "./checkpoint.mjs";
import { onPrompt } from "./prompt-submit.mjs";
import { onSessionStart } from "./session-start.mjs";

const MAX_STDIN_BYTES = 4 * 1024 * 1024;
const STDIN_TIMEOUT_MS = 1000;

/**
 * Read the hook's JSON input. Resolves to {} when stdin is empty, late or not JSON.
 * @param {NodeJS.ReadableStream} stream
 * @returns {Promise<Record<string, any>>}
 */
function readInput(stream) {
  return new Promise((resolve) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    let done = false;
    /** @param {Record<string, any>} v */
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
    };
    const timer = setTimeout(() => finish({}), STDIN_TIMEOUT_MS);
    stream.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_STDIN_BYTES) return finish({});
      chunks.push(Buffer.from(chunk));
    });
    stream.on("end", () => {
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        finish(v && typeof v === "object" ? v : {});
      } catch {
        finish({});
      }
    });
    stream.on("error", () => finish({}));
  });
}

/**
 * @param {string} event          session-start | prompt | stop | pre-compact | session-end | distill-worker
 * @param {string | undefined} arg the job path, for distill-worker
 * @param {import("../runtime/index.mjs").HookConfig} cfg
 * @param {NodeJS.ReadableStream} stdin
 * @param {Partial<import("./context.mjs").Deps>} [overrides]
 * @returns {Promise<string>}
 */
export async function runHook(event, arg, cfg, stdin, overrides = {}) {
  const log = overrides.log ?? createLogger(cfg.dataDir, cfg.debug, event);
  try {
    if (!cfg.enabled) return "";
    if (cfg.apiKey === "") {
      log.debug("no api key configured; doing nothing");
      return "";
    }
    /** @type {import("./context.mjs").Deps} */
    const deps = { cfg, log, ...overrides };
    if (event === "distill-worker") {
      if (arg) await runDistillJob(arg, deps);
      return "";
    }
    const input = await readInput(stdin);
    switch (event) {
      case "session-start":
        return await onSessionStart(input, deps);
      case "prompt":
        return await onPrompt(input, deps);
      case "stop":
        return onSessionCheckpoint(input, deps, false);
      case "pre-compact":
      case "session-end":
        return onSessionCheckpoint(input, deps, true);
      default:
        log.error("unknown hook event", { event });
        return "";
    }
  } catch (e) {
    log.error("hook failed", { error: String(/** @type {Error} */ (e)?.message ?? e) });
    return "";
  }
}
