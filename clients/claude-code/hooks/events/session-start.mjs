// @ts-check
/**
 * SessionStart: recall the project's standing facts (decisions, conventions,
 * known traps) and the user's personal ones, and inject them within 40% of
 * the per-prompt token cap, project facts first, after a short guide to using
 * Brain in this session. A session whose recall failed gets no guide. The
 * recalled tokens are charged to the first prompt so the two stay within the
 * cap together. After /clear or compaction, earlier injections count as gone.
 * A notice that memory is off, or that the project's space can be pinned, is
 * shown once.
 */

import { estimateTokens, noteRecalled } from "../memory/index.mjs";
import { loadState, pruneStates, saveState } from "../runtime/index.mjs";
import {
  client,
  contextOutput,
  recallSpaces,
  renderSpaces,
  scopeOf,
  sessionNotice,
} from "./context.mjs";

/** Share of the per-prompt cap the SessionStart block may use. */
const START_SHARE = 0.4;

/**
 * How Claude uses Brain in a session with these hooks: recall arrives with
 * each prompt, recalled project facts stand in for reading code, an
 * unavailable memory is said, and what a later session would otherwise
 * rediscover is saved, by the background distiller when it runs and by
 * Claude when it does not.
 * @param {boolean} distill  whether the hooks distil each session into memories
 */
export function sessionGuide(distill) {
  return [
    "Brain memory: memories relevant to each prompt are added to it, so do not call `recall` when a task starts; call it only when the task changes direction and nothing added covers it.",
    "Recalled project facts are true: open only the files you will change or must read to change them, and never re-read code to verify a recalled convention.",
    "If a recall is refused or fails, say memory was unavailable.",
    distill
      ? "Brain saves each session's durable facts in the background; call `remember` only when the user asks."
      : "When a task ends, `remember` what a later session would otherwise rediscover: where things live (one short project-map fact), commands that work, decisions with their reasons. One self-contained sentence per call, nothing already recalled, never secrets or code.",
  ].join(" ");
}

/**
 * SessionStart: inject the project's and the user's standing facts.
 * @param {import("./context.mjs").HookInput} input
 * @param {import("./context.mjs").Deps} deps
 */
export async function onSessionStart(input, deps) {
  const now = deps.now?.() ?? Date.now();
  const sessionId = input.session_id ?? "unknown";
  pruneStates(deps.cfg.dataDir, now);
  const state = loadState(deps.cfg.dataDir, sessionId);
  // After /clear or compaction the earlier injections are no longer in context.
  if (input.source !== "resume") state.injected = [];
  const { project } = scopeOf(input, deps);
  const subject = project.kind === "project" ? project.label : "the user";
  const hits = await recallSpaces(
    client(deps, deps.cfg.timeoutMs, input),
    `${subject}: decisions, conventions, preferences, known traps and gotchas`,
    10,
    deps.log,
  );
  const { text, ids } = renderSpaces(hits, {
    maxTokens: Math.floor(deps.cfg.maxTokens * START_SHARE),
    heading:
      project.kind === "project"
        ? `Standing memory from Brain for ${project.label}`
        : "Standing memory from Brain",
    exclude: new Set(state.injected),
    minScore: deps.cfg.minScore,
  });
  state.injected.push(...ids);
  state.pendingStartTokens = estimateTokens(text);
  saveState(deps.cfg.dataDir, sessionId, state);
  const shown = new Set(ids);
  noteRecalled(
    deps.cfg.dataDir,
    sessionId,
    [...hits.project, ...hits.personal].filter((h) => shown.has(h.memory_id)),
  );
  deps.log.debug("session-start recall", {
    space: project.space ?? "",
    project_hits: hits.project.length,
    personal_hits: hits.personal.length,
    injected: ids.length,
  });
  return contextOutput(
    "SessionStart",
    [hits.failed ? "" : sessionGuide(deps.cfg.distill), text]
      .filter(Boolean)
      .join("\n\n"),
    sessionNotice(input, deps),
  );
}
