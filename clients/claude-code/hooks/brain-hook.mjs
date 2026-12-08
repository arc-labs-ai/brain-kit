#!/usr/bin/env node
// @ts-check
/**
 * Entry point for every Brain hook: `node brain-hook.mjs <event>`.
 *
 * Events: session-start, prompt, stop, pre-compact, session-end, and the
 * internal distill-worker. The process always exits 0 and prints either one
 * `hookSpecificOutput` JSON document or nothing, so a Brain that is down,
 * slow, or refusing never shows up in the session. Errors go to
 * `<plugin data>/hooks.log`.
 */

import { runHook } from "./events/index.mjs";
import { loadConfig } from "./runtime/index.mjs";

const event = process.argv[2] ?? "";
const cfg = loadConfig();

// A foreground hook exits on its own deadline even if something hangs.
if (event !== "distill-worker") {
  setTimeout(() => process.exit(0), cfg.timeoutMs + 800).unref();
}

const out = await runHook(event, process.argv[3], cfg, process.stdin);
if (out !== "") {
  await new Promise((resolve) => process.stdout.write(out, () => resolve(undefined)));
}
process.exit(0);
