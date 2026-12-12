// @ts-check
/**
 * What every event handler shares: the hook input and dependency types, the
 * spaces and subject a session addresses, recall across the project and
 * personal spaces, the one-per-session notice, the stdout document, and a
 * Brain client bound to the configured backend, spaces, subject and deadline.
 */

import { createBrainClient } from "../brain/index.mjs";
import { estimateTokens, renderRecall } from "../memory/index.mjs";
import {
  claimProjectSpace,
  keySpaces,
  resolveProject,
  resolveSubject,
  sessionHealth,
  takePinOffer,
} from "../runtime/index.mjs";

/**
 * @typedef {object} HookInput
 * @property {string} [session_id]
 * @property {string} [transcript_path]
 * @property {string} [cwd]
 * @property {string} [hook_event_name]
 * @property {string} [prompt]
 * @property {string} [source]
 * @property {string} [trigger]
 * @property {string} [reason]
 */

/**
 * @typedef {object} Deps
 * @property {import("../runtime/index.mjs").HookConfig} cfg
 * @property {import("../runtime/index.mjs").Logger} log
 * @property {typeof fetch} [fetchImpl]
 * @property {() => number} [now]
 * @property {NodeJS.ProcessEnv} [env]
 * @property {(jobPath: string) => void} [startWorker]
 * @property {typeof import("../memory/index.mjs").runDistiller} [distiller]
 */

/**
 * @typedef {object} SessionScope
 * @property {import("../runtime/index.mjs").ProjectScope} project
 * @property {string} personal   the user's personal space; the project's own space under a space key
 * @property {string} subject
 * @property {string} [refusal]  why the key cannot serve this project; every call is refused with it
 */

/** @type {Map<string, SessionScope>} */
const scopes = new Map();

/**
 * The spaces and subject a hook addresses: the project containing the
 * session's working directory (else `CLAUDE_PROJECT_DIR`) and the user's
 * personal space, or, under a space key, the one space the key is bound to.
 * Resolved once per process for each directory.
 * @param {HookInput} input
 * @param {Deps} deps
 * @returns {SessionScope}
 */
export function scopeOf(input, deps) {
  const env = deps.env ?? process.env;
  const where = { cwd: input.cwd, projectDir: env.CLAUDE_PROJECT_DIR };
  const home = env.HOME || undefined;
  const key = [
    where.cwd,
    where.projectDir,
    home,
    deps.cfg.subject,
    deps.cfg.space,
    deps.cfg.dataDir,
  ].join("\0");
  const known = scopes.get(key);
  if (known) return known;
  const subject = resolveSubject(deps.cfg.subject, { home });
  const project = resolveProject(where, {
    dataDir: deps.cfg.dataDir,
    home,
    now: deps.now?.(),
  });
  const scope = { ...keySpaces(project, subject, deps.cfg.space), subject };
  scopes.set(key, scope);
  return scope;
}

/**
 * The stdout document that adds `context` to Claude's context for `eventName`
 * and shows `notice` to the user; "" when there is neither.
 * @param {string} eventName
 * @param {string} context
 * @param {string} [notice]
 */
export function contextOutput(eventName, context, notice = "") {
  if (context === "" && notice === "") return "";
  return JSON.stringify({
    ...(notice === "" ? {} : { systemMessage: notice }),
    ...(context === ""
      ? {}
      : { hookSpecificOutput: { hookEventName: eventName, additionalContext: context } }),
  });
}

/**
 * What the user should be told, at most once each: that Brain memory is off
 * for this session, and that a derived project space can be pinned.
 * @param {HookInput} input
 * @param {Deps} deps
 */
export function sessionNotice(input, deps) {
  if (!input.session_id) return "";
  /** @type {string[]} */
  const lines = [];
  {
    const outage = sessionHealth(
      deps.cfg.dataDir,
      input.session_id,
      deps.now,
    ).takeNotice();
    if (outage) {
      deps.log.error("brain memory off", { kind: outage.kind, detail: outage.detail });
      lines.push(
        outage.kind === "unconfigured"
          ? "Brain memory is off: no Brain URL is configured. Set the plugin's brain_url option."
          : outage.kind === "refused"
            ? `Brain memory is off: ${outage.detail}.`
            : `Brain memory is off for now: ${outage.detail}. Recall and saving resume when it answers.`,
      );
    }
  }
  const { project } = scopeOf(input, deps);
  if (
    (project.source === "remote" || project.source === "commit") &&
    project.registryKey !== undefined &&
    lines.length === 0 &&
    takePinOffer(deps.cfg.dataDir, project.registryKey)
  ) {
    lines.push(
      `Brain keeps memory for ${project.label} in space "${project.space}", derived from the ${
        project.source === "remote" ? "git remote" : "first commit"
      }. To keep it when the remote changes and share it with your team, run /brain-pin or commit .brain/project containing {"space":"${project.space}"}.`,
    );
  }
  return lines.join("\n");
}

/**
 * A Brain client for one hook run; `timeoutMs` bounds all of its calls
 * together. With a session id the client records and honours the session's
 * Brain health.
 * @param {Deps} deps
 * @param {number} [timeoutMs]
 * @param {HookInput} [input]
 */
export function client(deps, timeoutMs = deps.cfg.timeoutMs, input = {}) {
  const scope = scopeOf(input, deps);
  return createBrainClient({
    refusal: scope.refusal,
    baseUrl: deps.cfg.backendUrl,
    apiKey: deps.cfg.apiKey,
    subject: scope.subject,
    personalSpace: scope.personal,
    hasProject: scope.project.kind === "project",
    projectSpace: () => scope.project.space,
    claimProjectSpace: () =>
      claimProjectSpace(scope.project, deps.cfg.dataDir, deps.now?.()),
    timeoutMs,
    fetchImpl: deps.fetchImpl,
    log: deps.log,
    health: input.session_id
      ? sessionHealth(deps.cfg.dataDir, input.session_id, deps.now)
      : undefined,
  });
}

/** @param {string} text */
function sameText(text) {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Recall `query` from the project and the personal space in parallel, or
 * once when both are the same space (a space key). A personal memory
 * repeating a project memory (same id or same text) is dropped. A failed space contributes nothing and is logged, and `failed`
 * says so; a space Brain stayed busy for is skipped, and the client has
 * already logged it once.
 * @param {import("../brain/index.mjs").BrainClient} brain
 * @param {string} query
 * @param {number} maxResults  per space
 * @param {import("../runtime/index.mjs").Logger} log
 */
export async function recallSpaces(brain, query, maxResults, log) {
  const spaces = brain.spaces();
  const oneSpace = spaces.project !== undefined && spaces.project === spaces.personal;
  const [project, personal] = await Promise.allSettled([
    brain.recall(query, maxResults, { space: "project" }),
    oneSpace
      ? Promise.resolve([])
      : brain.recall(query, maxResults, { space: "personal" }),
  ]);
  let failed = false;
  for (const [name, r] of /** @type {const} */ ([
    ["project", project],
    ["personal", personal],
  ])) {
    if (r.status === "rejected" && r.reason?.code !== "brain.busy") {
      failed = true;
      log.error("recall failed", {
        space: name,
        error: String(r.reason?.message ?? r.reason),
      });
    }
  }
  const projectHits = project.status === "fulfilled" ? project.value : [];
  const seenIds = new Set(projectHits.map((h) => h.memory_id));
  const seenText = new Set(projectHits.map((h) => sameText(h.text)));
  const personalHits = (personal.status === "fulfilled" ? personal.value : []).filter(
    (h) => !seenIds.has(h.memory_id) && !seenText.has(sameText(h.text)),
  );
  return { project: projectHits, personal: personalHits, failed };
}

/**
 * Render project memories first, then personal ones in the budget left.
 * @param {{ project: import("../brain/index.mjs").RecallHit[], personal: import("../brain/index.mjs").RecallHit[] }} hits
 * @param {object} opts
 * @param {number} opts.maxTokens
 * @param {string} [opts.heading]          the project block's heading
 * @param {string} [opts.personalHeading]  the personal block's heading
 * @param {Set<string>} [opts.exclude]
 * @param {number} [opts.minScore]
 * @returns {{ text: string, ids: string[] }}
 */
export function renderSpaces(hits, opts) {
  const first = renderRecall(hits.project, {
    maxTokens: opts.maxTokens,
    heading: opts.heading,
    exclude: opts.exclude,
    minScore: opts.minScore,
  });
  const left = opts.maxTokens - estimateTokens(first.text) - (first.text === "" ? 0 : 1);
  const second = renderRecall(hits.personal, {
    maxTokens: Math.max(0, left),
    heading: opts.personalHeading ?? "Your personal memory from Brain",
    exclude: new Set([...(opts.exclude ?? []), ...first.ids]),
    minScore: opts.minScore,
  });
  return {
    text: [first.text, second.text].filter(Boolean).join("\n"),
    ids: [...first.ids, ...second.ids],
  };
}
