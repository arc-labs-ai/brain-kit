// @ts-check
/**
 * UserPromptSubmit: capture what the prompt explicitly asks to remember
 * (redacted, never code) into its one space, recall against the prompt from
 * the project and personal spaces, and inject the top matches that are not
 * already in context, project facts first, within the token cap left after
 * any SessionStart block. A recall Brain answered incompletely says so. A slash command, a prompt under twelve characters
 * and a bare follow-up ("yes", "go ahead") recall nothing.
 *
 * Capture and recall run concurrently under one deadline. A save that fails
 * or is cut off by the deadline is queued for the next checkpoint, and
 * Claude is told it is not saved yet.
 */

import {
  captureFacts,
  clip,
  estimateTokens,
  isFollowUp,
  loadNotes,
  noteRecalled,
  rememberIntent,
} from "../memory/index.mjs";
import { loadState, saveState } from "../runtime/index.mjs";
import { looksLikeCode, redact } from "../safety/index.mjs";
import { targetsOf } from "./checkpoint.mjs";
import {
  client,
  contextOutput,
  degradedNote,
  recallSpaces,
  renderSpaces,
  scopeOf,
  sessionNotice,
} from "./context.mjs";

const MIN_RECALL_PROMPT_CHARS = 12;
const MAX_QUERY_CHARS = 1000;

/**
 * @param {import("./context.mjs").HookInput} input
 * @param {import("./context.mjs").Deps} deps
 */
export async function onPrompt(input, deps) {
  const prompt = typeof input.prompt === "string" ? input.prompt : "";
  const sessionId = input.session_id ?? "unknown";
  const now = deps.now?.() ?? Date.now();
  const state = loadState(deps.cfg.dataDir, sessionId);
  const scope = scopeOf(input, deps);
  const brain = client(deps, deps.cfg.timeoutMs, input);

  const asked = rememberIntent(prompt).map((f) => ({ ...f, text: redact(f.text) }));
  const skippedAsCode = asked.filter((f) => looksLikeCode(f.text)).length;
  const candidates = asked.filter((f) => !looksLikeCode(f.text));
  const capture =
    candidates.length === 0
      ? Promise.resolve({ results: [] })
      : captureFacts(brain, candidates, {
          dataDir: deps.cfg.dataDir,
          targets: targetsOf(scope),
          now,
          recalled: loadNotes(deps.cfg.dataDir, sessionId).recalled,
          log: deps.log,
        });

  const wantsRecall =
    prompt.trim().length >= MIN_RECALL_PROMPT_CHARS &&
    !prompt.trim().startsWith("/") &&
    !isFollowUp(prompt);
  const recall = wantsRecall
    ? recallSpaces(brain, redact(clip(prompt, MAX_QUERY_CHARS)), 10, deps.log)
    : Promise.resolve({ project: [], personal: [], degraded: [] });

  const [captured, hits] = await Promise.all([
    capture.catch((e) => {
      deps.log.error("remember capture failed", { error: String(e?.message ?? e) });
      return { results: [] };
    }),
    recall,
  ]);

  /** @type {string[]} */
  const savedIds = [];
  let queued = 0;
  for (const r of captured.results) {
    if (r.memoryId && r.outcome !== "queued" && r.outcome !== "rejected") {
      savedIds.push(r.memoryId);
    } else if (r.outcome === "queued") {
      queued++;
    }
  }
  const notes = [
    savedIds.length > 0
      ? `Brain holds what this prompt asked to remember (memory ${savedIds.join(", ")}); no need to store it again.`
      : "",
    queued > 0
      ? "Brain could not save what this prompt asked to remember yet; it is queued and is saved at a later checkpoint."
      : "",
  ].filter(Boolean);
  const note = notes.join("\n");
  const incomplete = degradedNote(hits.degraded);

  const budget =
    deps.cfg.maxTokens -
    state.pendingStartTokens -
    estimateTokens(note) -
    estimateTokens(incomplete);
  const { text, ids } = renderSpaces(hits, {
    maxTokens: Math.max(0, budget),
    exclude: new Set([...state.injected, ...savedIds]),
    minScore: deps.cfg.minScore,
  });
  state.injected.push(...ids);
  state.pendingStartTokens = 0;
  saveState(deps.cfg.dataDir, sessionId, state);
  const shown = new Set(ids);
  noteRecalled(
    deps.cfg.dataDir,
    sessionId,
    [...hits.project, ...hits.personal].filter((h) => shown.has(h.memory_id)),
  );
  deps.log.debug("prompt", {
    space: scope.project.space ?? "",
    project_hits: hits.project.length,
    personal_hits: hits.personal.length,
    injected: ids.length,
    saved: savedIds.length,
    queued,
  });
  return contextOutput(
    "UserPromptSubmit",
    [text, incomplete, note].filter(Boolean).join("\n\n"),
    [sessionNotice(input, deps), captureNotice(captured.results, skippedAsCode)]
      .filter(Boolean)
      .join("\n"),
  );
}

/**
 * The one line the user sees when something they asked to remember was not
 * saved; "" when everything was.
 * @param {import("../memory/index.mjs").CaptureResult[]} results
 * @param {number} skippedAsCode  facts refused because they read as code
 */
function captureNotice(results, skippedAsCode) {
  const queued = results.filter((r) => r.outcome === "queued");
  const rejected = results.filter((r) => r.outcome === "rejected");
  const first = queued[0] ?? rejected[0];
  /** @param {string | undefined} e */
  const reason = (e) =>
    redact(String(e ?? "unknown error"))
      .replace(/\s+/g, " ")
      .slice(0, 120);
  /** @type {string[]} */
  const parts = [];
  if (queued.length > 0) {
    parts.push(`${queued.length} queued for retry (${reason(queued[0]?.error)})`);
  }
  if (rejected.length > 0) {
    parts.push(`${rejected.length} refused (${reason(rejected[0]?.error)})`);
  }
  if (skippedAsCode > 0) parts.push(`${skippedAsCode} skipped as code`);
  if (parts.length === 0) return "";
  const what = first ? ` "${clip(first.text, 60)}"` : "";
  return `Brain did not save what you asked to remember${what}: ${parts.join("; ")}.`;
}
