// @ts-check
/**
 * Per-session state under `<data>/sessions/`, the session's distill lock,
 * and the canonical form of a fact.
 *
 * The state records which memory ids are already in Claude's context (so a
 * later prompt does not inject them again), how many tokens the SessionStart
 * block spent (so the first prompt stays within the shared cap), and how far
 * the transcript has been distilled.
 */

import { createHash } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "./json-file.mjs";

const STATE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const LOCK_STALE_MS = 5 * 60 * 1000;
const MAX_IDS = 500;

/**
 * @typedef {object} SessionState
 * @property {string[]} injected          memory ids already injected this session
 * @property {number} pendingStartTokens  SessionStart tokens not yet charged to a prompt
 * @property {number} transcriptOffset    bytes of the transcript already distilled
 * @property {number} lastDistillAt       epoch ms of the last distillation
 */

/** @returns {SessionState} */
export function emptyState() {
  return {
    injected: [],
    pendingStartTokens: 0,
    transcriptOffset: 0,
    lastDistillAt: 0,
  };
}

/** @param {string} s */
function sha256(s) {
  return createHash("sha256").update(s).digest("hex");
}

/**
 * The canonical form two phrasings of the same fact share: case, spacing and
 * trailing punctuation do not matter.
 * @param {string} fact
 */
export function normalizeFact(fact) {
  return fact
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[\s.!;,:]+$/, "")
    .trim();
}

/** @param {string} sessionId */
function fileId(sessionId) {
  return /^[A-Za-z0-9-]{1,80}$/.test(sessionId)
    ? sessionId
    : sha256(sessionId).slice(0, 32);
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 */
function statePath(dataDir, sessionId) {
  return join(dataDir, "sessions", `${fileId(sessionId)}.json`);
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @returns {SessionState}
 */
export function loadState(dataDir, sessionId) {
  try {
    const raw = JSON.parse(readFileSync(statePath(dataDir, sessionId), "utf8"));
    const base = emptyState();
    return {
      injected: Array.isArray(raw.injected) ? raw.injected.map(String) : base.injected,
      pendingStartTokens: Number(raw.pendingStartTokens) || 0,
      transcriptOffset: Number(raw.transcriptOffset) || 0,
      lastDistillAt: Number(raw.lastDistillAt) || 0,
    };
  } catch {
    return emptyState();
  }
}

/**
 * Write the state atomically.
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {SessionState} state
 */
export function saveState(dataDir, sessionId, state) {
  writeJsonAtomic(statePath(dataDir, sessionId), {
    ...state,
    injected: state.injected.slice(-MAX_IDS),
  });
}

/**
 * Remove session state files untouched for two weeks.
 * @param {string} dataDir
 * @param {number} now
 */
export function pruneStates(dataDir, now) {
  const dir = join(dataDir, "sessions");
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    try {
      const p = join(dir, name);
      if (now - statSync(p).mtimeMs > STATE_TTL_MS) unlinkSync(p);
    } catch {
      // Raced with another hook; ignore.
    }
  }
}

/**
 * Take the per-session distill lock, or return undefined when another
 * distiller holds it. A lock older than five minutes is stale and is taken over.
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {number} now
 * @returns {(() => void) | undefined}  releases the lock
 */
export function acquireLock(dataDir, sessionId, now) {
  const dir = join(dataDir, "locks");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${fileId(sessionId)}.lock`);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      closeSync(openSync(path, "wx", 0o600));
      return () => {
        try {
          unlinkSync(path);
        } catch {
          // Already gone.
        }
      };
    } catch {
      try {
        if (now - statSync(path).mtimeMs > LOCK_STALE_MS) {
          unlinkSync(path);
          continue;
        }
      } catch {
        continue;
      }
      return undefined;
    }
  }
  return undefined;
}
