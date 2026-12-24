// @ts-check
/**
 * Capturing facts into Brain without duplicates, echoes or loss. Each fact
 * goes to exactly one space — the project's or the user's personal space —
 * and every check below runs against that space.
 *
 * Each candidate fact (already redacted) gets exactly one outcome:
 *
 * - `known`     the space's ledger already maps the fact to a memory;
 * - `echo`      it only restates a memory this session was shown (by id or by
 *               wording) — distilled facts only;
 * - `duplicate` recall in the same space finds a near-duplicate (score >=
 *               `DUPLICATE_SCORE`); for a replacing fact, only a hit with the
 *               same normalised text, since a changed value scores as high as
 *               a paraphrase;
 * - `stored`    written to Brain. A fact that replaces an earlier one first
 *               forgets the closest memory scoring >= `SUPERSEDE_SCORE`, then
 *               stores the new fact: on a space, forget-then-remember is the
 *               only correction that takes effect;
 * - `queued`    Brain was unreachable or refused for a passing reason; the
 *               fact is in the space's retry queue. After the first such
 *               failure the remaining candidates are queued without a call;
 * - `rejected`  Brain refused the fact itself (400, 404, 413, 422), the
 *               space takes no writes, or the session has no such space
 *               (no project space outside a project); it is not retried.
 *
 * Every outcome except `queued` is final, and `queued` is durable on disk, so
 * a caller may treat the whole batch as handled once this returns.
 *
 * Thresholds were measured on the local stack (2026-12-08): paraphrased
 * duplicates scored 0.82–0.98, the same sentence with one value changed
 * 0.72–0.97, related facts 0.54–0.56, unrelated facts 0.38 or less.
 */

import { normalizeFact } from "../runtime/index.mjs";
import { ledgerLookup, spaceFactKey, updateLedger } from "./ledger.mjs";
import { readQueue, updateQueue } from "./queue.mjs";

/** Recall score at or above which a fact is already stored. */
export const DUPLICATE_SCORE = 0.8;
/** Recall score at or above which a memory is the one a replacing fact supersedes. */
export const SUPERSEDE_SCORE = 0.65;
/** Share of a fact's content words found in one recalled memory that makes it an echo. */
export const ECHO_OVERLAP = 0.8;

const DEDUPE_RECALL_RESULTS = 5;

const STOP_WORDS = new Set(
  (
    "the and for are but not you all any can had her was one our out has have this that " +
    "with from they will would there their what when which who how its into than then them " +
    "these those been being were also only just more most some such very should must use uses " +
    "used using project user users we us is be it to of in on at as by an or so do does"
  ).split(" "),
);

/** @typedef {import("./classify.mjs").SpaceKind} SpaceKind */

/**
 * @typedef {object} Candidate
 * @property {string} text          the redacted fact
 * @property {SpaceKind} space      the one space the fact is sent to
 * @property {boolean} replaces     the fact replaces an earlier memory
 * @property {number} [queuedAt]    when it was first queued, for a retried fact
 */

/**
 * @typedef {"known" | "echo" | "duplicate" | "stored" | "queued" | "rejected"} Outcome
 */

/**
 * @typedef {object} CaptureResult
 * @property {string} text
 * @property {SpaceKind} space
 * @property {string} key
 * @property {Outcome} outcome
 * @property {string} [memoryId]   the stored memory, or the one already holding the fact
 * @property {string} [replaced]   the memory forgotten in favour of this fact
 * @property {string} [error]      why a queued or rejected fact was not stored
 */

/**
 * The Brain calls capture needs; each names the space it addresses.
 * `forget` is optional: without it a replacing fact is stored and the memory
 * it supersedes stays.
 * @typedef {object} CaptureClient
 * @property {(query: string, maxResults: number, opts: { space: SpaceKind }) => Promise<{ hits: Array<{ memory_id: string, text: string, similarity_score?: number }> }>} recall
 * @property {(text: string, idempotencyKey: string, opts: { space: SpaceKind }) => Promise<{ memory_id: string }>} store
 * @property {(memoryId: string, opts: { space: SpaceKind }) => Promise<unknown>} [forget]
 */

/**
 * @typedef {object} CaptureContext
 * @property {string} dataDir
 * @property {Record<SpaceKind, string | undefined>} targets  the ledger and queue identity of each space; undefined when the session has no such space
 * @property {number} now
 * @property {import("./session-notes.mjs").RecalledNote[]} recalled  memories this session was shown
 * @property {import("../runtime/index.mjs").Logger} log
 */

/** Refusals that are final whatever their status: the space takes no writes. */
const FINAL_CODES = new Set(["scope.read_only", "scope.no_project"]);

/**
 * Whether a failure can pass on its own (outage, auth, missing provider key,
 * rate limit) rather than being a refusal of the fact itself.
 * @param {unknown} e
 */
export function isTransient(e) {
  const code = /** @type {{ code?: unknown }} */ (e)?.code;
  if (typeof code === "string" && FINAL_CODES.has(code)) return false;
  const status = /** @type {{ status?: unknown }} */ (e)?.status;
  if (typeof status !== "number") return true;
  return status >= 500 || [401, 403, 408, 409, 425, 429].includes(status);
}

/** @param {string} text */
function contentWords(text) {
  return new Set(
    text
      .replace(/^\s*\[[^\]]*\]\s*/, "")
      .toLowerCase()
      .split(/[^a-z0-9_.:/-]+/)
      .map((w) => w.replace(/^[.:/-]+|[.:/-]+$/g, ""))
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w)),
  );
}

/**
 * The recalled memory `fact` only restates: one whose id the fact cites, or
 * one containing at least `ECHO_OVERLAP` of the fact's content words.
 * @param {string} fact
 * @param {import("./session-notes.mjs").RecalledNote[]} recalled
 * @returns {import("./session-notes.mjs").RecalledNote | undefined}
 */
export function echoOf(fact, recalled) {
  const cited = recalled.find((r) => r.id.length >= 6 && fact.includes(r.id));
  if (cited) return cited;
  const words = contentWords(fact);
  if (words.size < 3) return undefined;
  for (const r of recalled) {
    const known = contentWords(r.text);
    let shared = 0;
    for (const w of words) if (known.has(w)) shared++;
    if (shared / words.size >= ECHO_OVERLAP) return r;
  }
  return undefined;
}

/**
 * Whether a stored memory and a fact say the same thing word for word, once
 * case, spacing, trailing punctuation and a leading tag are ignored.
 * @param {string} memory
 * @param {string} fact
 */
function sameText(memory, fact) {
  return normalizeFact(memory.replace(/^\s*\[[^\]]*\]\s*/, "")) === normalizeFact(fact);
}

/**
 * @template {{ memory_id: string, similarity_score?: number }} H
 * @param {H[]} hits
 * @returns {H | undefined}
 */
function bestHit(hits) {
  let best;
  for (const h of hits) {
    if (typeof h.similarity_score !== "number") continue;
    if (!best || h.similarity_score > /** @type {number} */ (best.similarity_score))
      best = h;
  }
  return best;
}

/** @param {unknown} e */
function message(e) {
  return String(/** @type {Error} */ (e)?.message ?? e).slice(0, 200);
}

/**
 * Capture `candidates`, in order, each into its own space. Updates each
 * space's ledger and retry queue before returning; throws only when those
 * local files cannot be written.
 * @param {CaptureClient} brain
 * @param {Candidate[]} candidates
 * @param {CaptureContext} ctx
 * @returns {Promise<{ results: CaptureResult[], dropped: number }>}
 */
export async function captureFacts(brain, candidates, ctx) {
  /** @type {CaptureResult[]} */
  const results = [];
  /** @type {Record<SpaceKind, { put: Array<[string, string]>, forgotten: string[], queue: Array<{ key: string, text: string, replaces: boolean, queuedAt?: number }> }>} */
  const changes = {
    project: { put: [], forgotten: [], queue: [] },
    personal: { put: [], forgotten: [], queue: [] },
  };
  /** @type {string | undefined} */
  let down;

  /**
   * @param {Candidate} c
   * @param {string} key
   * @param {boolean} replaces
   * @param {string} error
   * @returns {CaptureResult}
   */
  const enqueue = (c, key, replaces, error) => {
    changes[c.space].queue.push({ key, text: c.text, replaces, queuedAt: c.queuedAt });
    return { text: c.text, space: c.space, key, outcome: "queued", error };
  };

  for (const c of candidates) {
    const space = { space: c.space };
    const target = ctx.targets[c.space];
    const change = changes[c.space];
    if (target === undefined) {
      results.push({
        text: c.text,
        space: c.space,
        key: "",
        outcome: "rejected",
        error: `no ${c.space} space here`,
      });
      continue;
    }
    const key = spaceFactKey(target, c.text);
    if (down !== undefined) {
      results.push(enqueue(c, key, c.replaces, down));
      continue;
    }
    const known = ledgerLookup(ctx.dataDir, target, key);
    if (known !== undefined) {
      results.push({
        text: c.text,
        space: c.space,
        key,
        outcome: "known",
        memoryId: known,
      });
      continue;
    }
    const echo = c.replaces ? undefined : echoOf(c.text, ctx.recalled);
    if (echo) {
      results.push({
        text: c.text,
        space: c.space,
        key,
        outcome: "echo",
        memoryId: echo.id,
      });
      continue;
    }

    let best;
    try {
      best = bestHit((await brain.recall(c.text, DEDUPE_RECALL_RESULTS, space)).hits);
    } catch (e) {
      if (isTransient(e)) {
        down = message(e);
        results.push(enqueue(c, key, c.replaces, down));
        continue;
      }
      ctx.log.error("duplicate check failed; storing without it", { error: message(e) });
    }
    const score = best?.similarity_score ?? Number.NEGATIVE_INFINITY;
    const same = c.replaces
      ? best !== undefined && sameText(best.text, c.text)
      : best !== undefined && score >= DUPLICATE_SCORE;
    if (best && same) {
      change.put.push([key, best.memory_id]);
      results.push({
        text: c.text,
        space: c.space,
        key,
        outcome: "duplicate",
        memoryId: best.memory_id,
      });
      continue;
    }

    /** @type {string | undefined} */
    let replaced;
    if (c.replaces && best && score >= SUPERSEDE_SCORE) {
      if (brain.forget) {
        try {
          await brain.forget(best.memory_id, space);
          replaced = best.memory_id;
          change.forgotten.push(best.memory_id);
        } catch (e) {
          if (isTransient(e)) {
            down = message(e);
            results.push(enqueue(c, key, true, down));
            continue;
          }
          ctx.log.error("superseded memory not forgotten", { error: message(e) });
        }
      } else {
        ctx.log.error("superseded memory kept: the Brain client cannot forget", {
          memory_id: best.memory_id,
        });
      }
    }

    try {
      const r = await brain.store(c.text, key, space);
      change.put.push([key, r.memory_id]);
      results.push({
        text: c.text,
        space: c.space,
        key,
        outcome: "stored",
        memoryId: r.memory_id,
        replaced,
      });
    } catch (e) {
      if (isTransient(e)) {
        down = message(e);
        results.push({
          ...enqueue(c, key, c.replaces && replaced === undefined, down),
          replaced,
        });
      } else {
        results.push({
          text: c.text,
          space: c.space,
          key,
          outcome: "rejected",
          error: message(e),
          replaced,
        });
      }
    }
  }

  let dropped = 0;
  for (const kind of /** @type {SpaceKind[]} */ (["project", "personal"])) {
    const change = changes[kind];
    const target = ctx.targets[kind];
    if (target === undefined) continue;
    if (updateLedger(ctx.dataDir, target, change) === "busy") {
      ctx.log.debug("ledger busy; entries not recorded", { space: kind });
    }
    if (change.queue.length > 0) {
      dropped += updateQueue(ctx.dataDir, target, ctx.now, { add: change.queue });
    }
  }
  if (dropped > 0) ctx.log.error("retry queue full; oldest facts dropped", { dropped });
  return { results, dropped };
}

/**
 * Retry the queued facts of both spaces. A fact leaves its queue once it has
 * any outcome other than `queued`.
 * @param {CaptureClient} brain
 * @param {CaptureContext} ctx
 */
export async function retryQueued(brain, ctx) {
  /** @type {Candidate[]} */
  const queued = [];
  for (const kind of /** @type {SpaceKind[]} */ (["project", "personal"])) {
    const target = ctx.targets[kind];
    if (target === undefined) continue;
    for (const f of readQueue(ctx.dataDir, target, ctx.now)) {
      queued.push({
        text: f.text,
        space: kind,
        replaces: f.replaces,
        queuedAt: f.queuedAt,
      });
    }
  }
  if (queued.length === 0) return [];
  const { results } = await captureFacts(brain, queued, { ...ctx, recalled: [] });
  for (const kind of /** @type {SpaceKind[]} */ (["project", "personal"])) {
    const done = results
      .filter((r) => r.space === kind && r.outcome !== "queued")
      .map((r) => r.key);
    const target = ctx.targets[kind];
    if (done.length > 0 && target !== undefined)
      updateQueue(ctx.dataDir, target, ctx.now, { done });
  }
  return results;
}
