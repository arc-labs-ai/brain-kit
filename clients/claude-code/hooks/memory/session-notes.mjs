// @ts-check
/**
 * What the memory module keeps per session under `<data>/memory/sessions/`:
 *
 * - `recalled`: every memory injected at SessionStart or returned by recall
 *   this session, by id and text (the most recent `MAX_RECALLED`). A distilled
 *   fact that only restates one of them is an echo and is not stored.
 * - `progress`: how much of the undistilled conversation after the session's
 *   transcript offset is already distilled, as a character count and a hash
 *   of that prefix. The transcript only grows, so the same offset yields the
 *   same prefix; a prefix whose hash no longer matches is distilled again.
 *
 * Notes untouched for `NOTES_TTL_MS` are pruned.
 */

import { readJsonFile, writeJsonAtomic } from "../runtime/index.mjs";
import { pruneRecords, recordPath, sha256 } from "./files.mjs";

export const MAX_RECALLED = 300;
export const NOTES_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_RECALLED_TEXT_CHARS = 600;

/**
 * @typedef {object} RecalledNote
 * @property {string} id
 * @property {string} text
 */

/**
 * @typedef {object} DistillProgress
 * @property {number} offset  the transcript offset the prefix starts at
 * @property {number} chars   characters of conversation already distilled
 * @property {string} hash    sha256 of those characters
 */

/**
 * @typedef {object} SessionNotes
 * @property {RecalledNote[]} recalled
 * @property {DistillProgress | undefined} progress
 */

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @returns {SessionNotes}
 */
export function loadNotes(dataDir, sessionId) {
  const raw = readJsonFile(recordPath(dataDir, "sessions", sessionId));
  const recalled = Array.isArray(raw?.recalled)
    ? raw.recalled.filter(
        (/** @type {any} */ r) =>
          r && typeof r.id === "string" && typeof r.text === "string",
      )
    : [];
  const p = raw?.progress;
  const progress =
    p &&
    typeof p.offset === "number" &&
    typeof p.chars === "number" &&
    typeof p.hash === "string"
      ? { offset: p.offset, chars: p.chars, hash: p.hash }
      : undefined;
  return { recalled, progress };
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {SessionNotes} notes
 */
function saveNotes(dataDir, sessionId, notes) {
  writeJsonAtomic(recordPath(dataDir, "sessions", sessionId), {
    recalled: notes.recalled.slice(-MAX_RECALLED),
    progress: notes.progress,
  });
}

/**
 * Add recalled memories to the session's notes; a memory already noted keeps
 * one entry.
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {Array<{ memory_id: string, text: string }>} hits
 */
export function noteRecalled(dataDir, sessionId, hits) {
  if (hits.length === 0) return;
  const notes = loadNotes(dataDir, sessionId);
  const ids = new Set(hits.map((h) => h.memory_id));
  notes.recalled = notes.recalled.filter((r) => !ids.has(r.id));
  for (const h of hits) {
    notes.recalled.push({
      id: h.memory_id,
      text: h.text.slice(0, MAX_RECALLED_TEXT_CHARS),
    });
  }
  saveNotes(dataDir, sessionId, notes);
}

/**
 * Characters at the start of `conversation` (read from `offset`) already
 * distilled by an earlier run.
 * @param {SessionNotes} notes
 * @param {number} offset
 * @param {string} conversation
 */
export function distilledPrefix(notes, offset, conversation) {
  const p = notes.progress;
  if (!p || p.offset !== offset || p.chars > conversation.length) return 0;
  return sha256(conversation.slice(0, p.chars)) === p.hash ? p.chars : 0;
}

/**
 * Record distill progress within the conversation after `offset`;
 * `chars` 0 clears it.
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {number} offset
 * @param {string} conversation
 * @param {number} chars
 */
export function noteProgress(dataDir, sessionId, offset, conversation, chars) {
  const notes = loadNotes(dataDir, sessionId);
  notes.progress =
    chars > 0 ? { offset, chars, hash: sha256(conversation.slice(0, chars)) } : undefined;
  saveNotes(dataDir, sessionId, notes);
}

/**
 * Remove session notes untouched for two weeks.
 * @param {string} dataDir
 * @param {number} now
 */
export function pruneNotes(dataDir, now) {
  pruneRecords(dataDir, "sessions", NOTES_TTL_MS, now);
}
