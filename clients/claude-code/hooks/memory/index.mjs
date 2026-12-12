// @ts-check
/**
 * What is remembered and how recall is shown: remember-intent detection,
 * which space a fact belongs to and whether it is a convention, follow-up prompts that carry no topic to
 * recall, session distillation in windows, capturing
 * facts without duplicates, echoes or loss (per-space ledger and bounded
 * retry queue), per-session notes, and the token-capped recall block.
 */

/** @typedef {import("./classify.mjs").SpaceKind} SpaceKind */
/** @typedef {import("./capture.mjs").CaptureClient} CaptureClient */
/** @typedef {import("./capture.mjs").CaptureResult} CaptureResult */

export {
  DUPLICATE_SCORE,
  SUPERSEDE_SCORE,
  captureFacts,
  echoOf,
  isTransient,
  retryQueued,
} from "./capture.mjs";
export { classifyFact, isConvention, splitSpaceTag } from "./classify.mjs";
export {
  FINAL_MIN_CHARS,
  MAX_WINDOWS_PER_RUN,
  STOP_MIN_CHARS,
  WINDOW_CHARS,
  buildDistillPrompt,
  parseFacts,
  runDistiller,
  windowEnds,
} from "./distill.mjs";
export { isFollowUp, rememberIntent, saysReplaces } from "./intent.mjs";
export { MAX_LEDGER_ENTRIES, ledgerLookup, spaceFactKey } from "./ledger.mjs";
export { MAX_QUEUED, readQueue } from "./queue.mjs";
export { clip, estimateTokens, renderRecall } from "./render.mjs";
export {
  distilledPrefix,
  loadNotes,
  noteProgress,
  noteRecalled,
  pruneNotes,
} from "./session-notes.mjs";
