// @ts-check
/**
 * The per-space retry queue: facts that could not be stored because Brain
 * was unreachable or refused for a reason that can pass (5xx, timeout, 401,
 * 409, 429). A target is one space (a project's, or the user's personal
 * space); its queue is retried by the next distill run that addresses that
 * space, so each fact lands where it was meant to.
 *
 * The queue is bounded: at most `MAX_QUEUED` facts per target, the oldest
 * dropped first, and a fact older than `QUEUE_TTL_MS` is dropped. Every fact
 * is redacted again before it is written to disk.
 */

import { readJsonFile, updateJsonFile } from "../runtime/index.mjs";
import { redact } from "../safety/index.mjs";
import { recordPath } from "./files.mjs";

export const MAX_QUEUED = 50;
export const QUEUE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * @typedef {object} QueuedFact
 * @property {string} key        the space fact key, also the Idempotency-Key
 * @property {string} text       the redacted fact
 * @property {boolean} replaces  the fact replaces an earlier memory not yet forgotten
 * @property {number} queuedAt   epoch ms
 */

/**
 * @param {string} dataDir
 * @param {string} target
 * @param {number} now
 * @returns {QueuedFact[]}  oldest first, expired entries removed
 */
export function readQueue(dataDir, target, now) {
  return factsOf(readJsonFile(recordPath(dataDir, "queue", target)), now);
}

/**
 * @param {any} raw  the queue file's content
 * @param {number} now
 * @returns {QueuedFact[]}
 */
function factsOf(raw, now) {
  if (!Array.isArray(raw?.facts)) return [];
  return raw.facts.filter(
    (/** @type {any} */ f) =>
      f &&
      typeof f.key === "string" &&
      typeof f.text === "string" &&
      typeof f.queuedAt === "number" &&
      now - f.queuedAt <= QUEUE_TTL_MS,
  );
}

/**
 * Add `add` to the queue (a retried fact keeps its first `queuedAt`) and
 * remove the facts whose keys are in `done`. Returns how many facts were
 * dropped to keep the queue within its bound.
 * Throws `QueueBusyError` when another hook held the queue past the lock
 * wait: the change is not made, and the facts it carried are not queued.
 * @param {string} dataDir
 * @param {string} target
 * @param {number} now
 * @param {{ add?: Array<Omit<QueuedFact, "queuedAt"> & { queuedAt?: number }>, done?: string[] }} change
 * @returns {number}
 */
export function updateQueue(dataDir, target, now, change) {
  const add = (change.add ?? []).map((f) => ({
    key: f.key,
    text: redact(f.text),
    replaces: f.replaces === true,
    queuedAt: f.queuedAt ?? now,
  }));
  const remove = new Set([...(change.done ?? []), ...add.map((f) => f.key)]);
  let dropped = 0;
  const outcome = updateJsonFile(recordPath(dataDir, "queue", target), (raw) => {
    const facts = factsOf(raw, now).filter((f) => !remove.has(f.key));
    facts.push(...add);
    facts.sort((a, b) => a.queuedAt - b.queuedAt);
    dropped = Math.max(0, facts.length - MAX_QUEUED);
    return { target, facts: facts.slice(dropped) };
  });
  if (outcome === "busy") throw new QueueBusyError(target);
  return dropped;
}

/** Another hook held a retry queue past the lock wait. */
export class QueueBusyError extends Error {
  /** @param {string} target */
  constructor(target) {
    super(`the retry queue for ${target} is busy`);
    this.name = "QueueBusyError";
  }
}
