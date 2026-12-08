// @ts-check
/**
 * The per-space ledger of facts already in Brain.
 *
 * A target is one space: a project's space, or the user's personal space,
 * which every project shares. A fact is keyed by its target and its
 * normalised text, never by session, so a resumed or forked session, or
 * another session on the same space, finds the facts an earlier one stored or
 * found already present. The same key is the write's `Idempotency-Key`, so a
 * second machine storing the same fact in the same space is deduplicated by
 * the backend. Each entry names the memory that holds the fact; forgetting
 * that memory removes its entries. The ledger keeps the most recent
 * `MAX_LEDGER_ENTRIES` facts per target.
 */

import { normalizeFact, readJsonFile, updateJsonFile } from "../runtime/index.mjs";
import { recordPath, sha256 } from "./files.mjs";

export const MAX_LEDGER_ENTRIES = 2000;

/**
 * The key of one fact in one target space; also a valid `Idempotency-Key`.
 * @param {string} target
 * @param {string} fact
 */
export function spaceFactKey(target, fact) {
  return `brain-hooks-${sha256(`${target}\0${normalizeFact(fact)}`).slice(0, 40)}`;
}

/**
 * @param {any} raw  the ledger file's content
 * @returns {Array<[string, string]>}  [fact key, memory id], oldest first
 */
function entriesOf(raw) {
  if (!Array.isArray(raw?.entries)) return [];
  return raw.entries.filter(
    (/** @type {unknown} */ e) =>
      Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "string",
  );
}

/**
 * The memory id already holding `key` in `target`, if any.
 * @param {string} dataDir
 * @param {string} target
 * @param {string} key
 * @returns {string | undefined}
 */
export function ledgerLookup(dataDir, target, key) {
  return entriesOf(readJsonFile(recordPath(dataDir, "ledger", target))).find(
    ([k]) => k === key,
  )?.[1];
}

/**
 * Record that `memoryId` holds each fact key in `put`, and drop every entry
 * that names a memory in `forgotten`. Returns `"busy"` when another hook held
 * the ledger past the lock wait; the change is then not recorded, which costs
 * one extra recall when the fact comes up again.
 * @param {string} dataDir
 * @param {string} target
 * @param {{ put?: Array<[string, string]>, forgotten?: string[] }} change
 * @returns {"written" | "unchanged" | "busy"}
 */
export function updateLedger(dataDir, target, change) {
  const put = change.put ?? [];
  const forgotten = new Set(change.forgotten ?? []);
  if (put.length === 0 && forgotten.size === 0) return "unchanged";
  const keys = new Set(put.map(([k]) => k));
  return updateJsonFile(recordPath(dataDir, "ledger", target), (raw) => {
    const entries = entriesOf(raw).filter(
      ([k, id]) => !keys.has(k) && !forgotten.has(id),
    );
    entries.push(...put.filter(([, id]) => !forgotten.has(id)));
    return { target, entries: entries.slice(-MAX_LEDGER_ENTRIES) };
  });
}
