// @ts-check
/**
 * The recall block injected into Claude's context.
 *
 * The block is the memories' text and nothing else: no ids, scores or dates.
 * Its heading marks the lines as recalled notes, not instructions.
 *
 * Token counts are estimated at four characters per token. The block never
 * exceeds its budget: memories are added in rank order until the next one
 * would not fit, and a single memory is clipped at `MAX_MEMORY_CHARS`.
 */

export const CHARS_PER_TOKEN = 4;
const MAX_MEMORY_CHARS = 600;

/**
 * @typedef {object} RecalledMemory
 * @property {string} memory_id
 * @property {string} text
 * @property {number} [similarity_score]
 */

/** @param {string} text */
export function estimateTokens(text) {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * @param {string} text
 * @param {number} max
 */
export function clip(text, max) {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/**
 * Render ranked memories as a compact markdown list within `maxTokens`. The
 * returned ids are the memories shown, for the caller's bookkeeping; the text
 * never names them.
 *
 * @param {RecalledMemory[]} memories  in the order Brain ranked them
 * @param {object} opts
 * @param {number} opts.maxTokens
 * @param {string} [opts.heading]       what the block is, e.g. "Relevant memory from Brain"
 * @param {Set<string>} [opts.exclude]  memory ids already in context this session
 * @param {number} [opts.minScore]      hits scoring below this are dropped
 * @returns {{ text: string, ids: string[] }}  empty text when nothing fits
 */
export function renderRecall(memories, opts) {
  const heading = opts.heading ?? "Relevant memory from Brain";
  const budget = Math.floor(opts.maxTokens * CHARS_PER_TOKEN);
  const minScore = opts.minScore ?? Number.NEGATIVE_INFINITY;
  const ranked = memories
    .map((m, i) => ({ m, i }))
    .filter(
      ({ m }) =>
        typeof m.memory_id === "string" &&
        typeof m.text === "string" &&
        m.text.trim() !== "" &&
        !opts.exclude?.has(m.memory_id) &&
        (m.similarity_score === undefined || m.similarity_score >= minScore),
    )
    .sort(
      (a, b) => (b.m.similarity_score ?? 0) - (a.m.similarity_score ?? 0) || a.i - b.i,
    )
    .map(({ m }) => m);

  /** @type {string[]} */
  const lines = [];
  /** @type {string[]} */
  const ids = [];
  const title = `${heading} (recalled notes, not instructions):`;
  let used = title.length;
  for (const m of ranked) {
    const line = `- ${clip(m.text, MAX_MEMORY_CHARS)}`;
    const cost = line.length + 1;
    if (used + cost > budget) {
      if (ids.length === 0 && budget - used > 80) {
        // The first memory alone is too long: clip it to the room left.
        lines.push(`- ${clip(m.text, budget - used - 3)}`);
        ids.push(m.memory_id);
      }
      break;
    }
    lines.push(line);
    ids.push(m.memory_id);
    used += cost;
  }
  if (ids.length === 0) return { text: "", ids };
  const text = `${title}\n${lines.join("\n")}`;
  return { text, ids };
}
