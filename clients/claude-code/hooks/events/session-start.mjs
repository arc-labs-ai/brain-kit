// @ts-check
/**
 * SessionStart: recall the project's standing facts (decisions, conventions,
 * known traps) and the user's personal ones, and inject them within 40% of
 * the per-prompt token cap, project facts first. The tokens spent are charged
 * to the first prompt so the two stay within the cap together. After /clear
 * or compaction, earlier injections count as gone. A notice that memory is
 * off, or that the project's space can be pinned, is shown once.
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
  return contextOutput("SessionStart", text, sessionNotice(input, deps));
}
