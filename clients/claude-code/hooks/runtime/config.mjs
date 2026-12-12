// @ts-check
/**
 * Hook configuration, resolved once from the environment the hook runs in.
 *
 * Claude Code exports every plugin `userConfig` option to hook processes as
 * `CLAUDE_PLUGIN_OPTION_<KEY>` and the plugin's persistent directory as
 * `CLAUDE_PLUGIN_DATA`. The `BRAIN_*` variables are overrides for running the
 * hooks outside Claude Code.
 *
 * `brain_url` is the one Brain both the hooks and the plugin's MCP server
 * talk to. It has no default: an unset URL means Brain is not configured.
 *
 * `brain_space` is the space a space key is bound to; connect sets it to the
 * space it granted. Set, every session addresses that one space. Empty, the
 * key must be a namespace key, and each project folder gets its own space.
 */

import { homedir } from "node:os";
import { join } from "node:path";

/**
 * @typedef {object} HookConfig
 * @property {boolean} enabled        false when `BRAIN_HOOKS=off` or inside a distiller child
 * @property {string} apiKey          the Brain API key; empty means the hooks do nothing
 * @property {string} backendUrl      base URL of the Brain HTTP API, without a trailing slash; "" when unset
 * @property {string | undefined} subject  the `subject` option; undefined derives one per user
 * @property {string | undefined} space    the space the key is bound to; undefined routes by project folder
 * @property {string} dataDir         where logs, session state and jobs live
 * @property {boolean} debug          write a line per step to the log
 * @property {number} maxTokens       injection cap per prompt, both recall hooks together
 * @property {number} timeoutMs       deadline for one hook's HTTP work
 * @property {boolean} distill        whether Stop / PreCompact / SessionEnd distil and store
 * @property {string} claudeBin       the `claude` executable the distiller runs
 * @property {string} distillModel    the model the distiller asks for
 * @property {number} minScore        recall hits scoring below this are not injected
 */

/**
 * Recalled memory injected per prompt, both recall hooks together, in
 * estimated tokens. The block is resent with every later model call of the
 * session, so it stays small.
 */
export const DEFAULT_MAX_TOKENS = 800;

/**
 * The lowest `similarity_score` a recalled memory needs to be injected. A
 * memory that answers the prompt scores about 0.38 to 0.60; one that shares
 * only the project's vocabulary scores below 0.27.
 */
export const DEFAULT_MIN_SCORE = 0.3;

/** @param {string | undefined} v */
function off(v) {
  return v !== undefined && /^(off|0|false|no|disabled?)$/i.test(v.trim());
}

/** @param {string | undefined} v */
function on(v) {
  return v !== undefined && /^(on|1|true|yes)$/i.test(v.trim());
}

/**
 * @param {string | undefined} v
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 */
function num(v, fallback, min, max) {
  const n = v === undefined || v.trim() === "" ? Number.NaN : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** @param {string | undefined} v */
function nonEmpty(v) {
  return v !== undefined && v.trim() !== "" ? v.trim() : undefined;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {HookConfig}
 */
export function loadConfig(env = process.env) {
  const backend =
    nonEmpty(env.CLAUDE_PLUGIN_OPTION_BRAIN_URL) ?? nonEmpty(env.BRAIN_URL) ?? "";
  return {
    enabled: !off(env.BRAIN_HOOKS) && !on(env.BRAIN_HOOKS_CHILD),
    apiKey:
      nonEmpty(env.CLAUDE_PLUGIN_OPTION_API_KEY) ?? nonEmpty(env.BRAIN_API_KEY) ?? "",
    backendUrl: backend.replace(/\/+$/, ""),
    subject: nonEmpty(env.CLAUDE_PLUGIN_OPTION_SUBJECT) ?? nonEmpty(env.BRAIN_SUBJECT),
    space: nonEmpty(env.CLAUDE_PLUGIN_OPTION_BRAIN_SPACE) ?? nonEmpty(env.BRAIN_SPACE),
    dataDir:
      nonEmpty(env.CLAUDE_PLUGIN_DATA) ??
      join(homedir(), ".claude", "plugins", "data", "brain-hooks"),
    debug: on(env.BRAIN_HOOKS_DEBUG),
    maxTokens: num(env.BRAIN_HOOKS_MAX_TOKENS, DEFAULT_MAX_TOKENS, 100, 8000),
    timeoutMs: num(env.BRAIN_HOOKS_TIMEOUT_MS, 2000, 200, 10000),
    distill: !off(env.BRAIN_HOOKS_DISTILL),
    claudeBin: nonEmpty(env.BRAIN_HOOKS_CLAUDE_BIN) ?? "claude",
    distillModel: nonEmpty(env.BRAIN_HOOKS_DISTILL_MODEL) ?? "haiku",
    minScore: num(env.BRAIN_HOOKS_MIN_SCORE, DEFAULT_MIN_SCORE, -1e9, 1e9),
  };
}
