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

/**
 * How Claude uses Brain in a session with these hooks. The notes added to each
 * prompt are what Brain holds for it, so Claude relies on them and calls
 * `recall` itself only when the task changes direction, for 3 to 5 results.
 * Recalled conventions and decisions stand in for reading code, but a note's
 * claim about the code is a lead that Claude checks in the code before acting
 * on it; when the code contradicts a note, Claude tells the user and offers to
 * correct or forget it, never silently. A note's reason is never presented as
 * something the user said unless the note records that. When memories disagree,
 * what the user said wins over what an agent recorded, and Claude asks when it
 * is unclear. A failed or refused Brain call is told to the user. A memory the
 * user says is wrong is forgotten by id, and a replacement is remembered only
 * when no memory already states the right fact. Saving is left to the
 * background distiller when it runs; when it does not, Claude saves at most one
 * or two facts that stay true for the next fresh session, never its own change,
 * a task status or a run's result.
 * @param {boolean} distill  whether the hooks distil each session into memories
 */
export function sessionGuide(distill) {
  return [
    'Brain memory: the notes added to each prompt are what Brain holds for it. Rely on them; do not call `recall` when a task starts. Call it only when the task changes direction and no note covers it, with `{"query": "<short topic>", "max_results": 5}` (3 to 5 results).',
    "Recalled conventions and decisions replace re-reading code. A note's claim about the code (what exists, what is fixed, how it behaves) is a lead: check it in the code before acting on it. When the code contradicts a note, tell the user and offer to correct or `forget` it; never act on it or fix it silently. Never present a note's reason as something the user said unless the note says the user said it. When memories disagree, what the user said beats what an agent recorded, even if older; ask if unclear.",
    "If a Brain call fails or is refused, say so to the user; never report success. If a recall fails, say memory was unavailable.",
    'When the user says a memory is wrong, `forget` it and its `collapsed` ids; only if no memory already states the right fact, `remember` it with `"replaces": [those ids]` instead. Never write that earlier memories were wrong.',
    distill
      ? "Brain saves each session's durable facts in the background; call `remember` only when the user asks."
      : 'Save with `remember` only facts that stay true for the next fresh session: conventions, where things live, decisions with their reasons. At most one or two, one self-contained sentence each, only ones recall did not return; never secrets or code. Never save this session\'s own change, a task status or a run\'s result ("fixed", "tests passed"); code and git record those.',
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
