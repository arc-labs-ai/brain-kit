// @ts-check
/**
 * SessionStart: recall the project's conventions (tooling, commands, rules)
 * and its standing facts (decisions, known traps) and the user's personal
 * ones, and inject them within 40% of the per-prompt token cap, after a short
 * guide to using Brain in this session. Conventions come first and are
 * recalled on their own query, so a rule every task must follow reaches the
 * session whatever the task's topic; they may use half of the budget, and the
 * standing facts the rest. A session whose recall failed gets no guide. The
 * recalled tokens are charged to the first prompt so the two stay within the
 * cap together. A recall Brain answered incompletely says so, within the
 * same share. After /clear or compaction, earlier injections count as gone.
 * A notice that memory is off, or that the project's space can be pinned, is
 * shown once.
 */

import { estimateTokens, isConvention, noteRecalled } from "../memory/index.mjs";
import { loadState, pruneStates, saveState } from "../runtime/index.mjs";
import {
  client,
  contextOutput,
  degradedNote,
  recallSpaces,
  renderSpaces,
  scopeOf,
  sessionNotice,
} from "./context.mjs";

/** Share of the per-prompt cap the SessionStart block may use. */
const START_SHARE = 0.4;

/** Share of the SessionStart budget the conventions block may use. */
const CONVENTIONS_SHARE = 0.5;

/** @param {string} subject */
const conventionsQuery = (subject) =>
  `${subject}: conventions and rules every task follows: package manager, tooling, build, test and lint commands, coding rules`;

/** @param {boolean} distill whether the hooks save durable facts in the background */
export function sessionGuide(distill) {
  return [
    'Before work, use injected Brain context for standing conventions. If it does not cover the task topic, call `recall` with `{"query": "<short topic>", "max_results": 5}`. Reuse that context until the topic changes.',
    "A note's claim about the code (what exists, what is fixed, how it behaves) is a lead: check it in the code before acting on it. When the code contradicts a note, tell the user and offer to correct or `forget` it; never act on it or fix it silently. Never present a note's reason as something the user said unless the note says the user said it. When memories disagree, what the user said beats what an agent recorded, even if older; ask if unclear.",
    "If a Brain call fails or is refused, say so to the user; never report success. If a recall fails, say memory was unavailable.",
    'When the user says a memory is wrong, `forget` it and its `collapsed` ids; only if no memory already states the right fact, `remember` it with `"replaces": [those ids]` instead. Never write that earlier memories were wrong.',
    distill
      ? "Brain saves each session's durable facts in the background; call `remember` only when the user asks."
      : 'After work, save with `remember` only facts that stay true for the next fresh session: conventions, where things live, decisions with their reasons. At most one or two, one self-contained sentence each, only ones recall did not return; never secrets or code. Never save this session\'s own change, a task status or a run\'s result ("fixed", "tests passed"); code and git record those.',
  ].join(" ");
}

/**
 * SessionStart: inject the project's conventions, then its and the user's
 * standing facts.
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
  const brain = client(deps, deps.cfg.timeoutMs, input);
  const [conventions, standing] = await Promise.all([
    recallSpaces(brain, conventionsQuery(subject), 10, deps.log),
    recallSpaces(
      brain,
      `${subject}: decisions, conventions, preferences, known traps and gotchas`,
      10,
      deps.log,
    ),
  ]);
  const incomplete = degradedNote([...conventions.degraded, ...standing.degraded]);
  const budget = Math.max(
    0,
    Math.floor(deps.cfg.maxTokens * START_SHARE) - estimateTokens(incomplete),
  );
  const rules = renderSpaces(
    {
      project: conventions.project.filter((h) => isConvention(h.text)),
      personal: conventions.personal.filter((h) => isConvention(h.text)),
    },
    {
      maxTokens: Math.floor(budget * CONVENTIONS_SHARE),
      heading:
        project.kind === "project"
          ? `Conventions from Brain for ${project.label}`
          : "Conventions from Brain",
      personalHeading: "Your conventions from Brain",
      exclude: new Set(state.injected),
      minScore: deps.cfg.minScore,
    },
  );
  const facts = renderSpaces(standing, {
    maxTokens: Math.max(
      0,
      budget - estimateTokens(rules.text) - (rules.text === "" ? 0 : 1),
    ),
    heading:
      project.kind === "project"
        ? `Standing memory from Brain for ${project.label}`
        : "Standing memory from Brain",
    exclude: new Set([...state.injected, ...rules.ids]),
    minScore: deps.cfg.minScore,
  });
  const text = [rules.text, facts.text, incomplete].filter(Boolean).join("\n");
  const ids = [...rules.ids, ...facts.ids];
  state.injected.push(...ids);
  state.pendingStartTokens = estimateTokens(text);
  saveState(deps.cfg.dataDir, sessionId, state);
  const shown = new Set(ids);
  noteRecalled(
    deps.cfg.dataDir,
    sessionId,
    [
      ...conventions.project,
      ...conventions.personal,
      ...standing.project,
      ...standing.personal,
    ].filter((h) => shown.has(h.memory_id)),
  );
  deps.log.debug("session-start recall", {
    space: project.space ?? "",
    project_hits: standing.project.length,
    personal_hits: standing.personal.length,
    convention_hits: conventions.project.length + conventions.personal.length,
    conventions: rules.ids.length,
    injected: ids.length,
  });
  return contextOutput(
    "SessionStart",
    [conventions.failed || standing.failed ? "" : sessionGuide(deps.cfg.distill), text]
      .filter(Boolean)
      .join("\n\n"),
    sessionNotice(input, deps),
  );
}
