/**
 * A `POST /v1/recall` 200 body as brain-edge sends it: the hits a test names,
 * each with the fields every hit carries, and the answer-level fields the SDK
 * refuses a recall without (`facets`, `paths` and both watermarks).
 */
export function recallAnswer(
  memories: ReadonlyArray<Record<string, unknown>>,
  answer: Record<string, unknown> = {},
) {
  return {
    shape: "passages",
    evidence_complete: true,
    ...answer,
    memories: memories.map((m) => ({ ingested_at: "1", exchange: [], claims: [], ...m })),
    facets: [],
    paths: [],
    settled_through_lsn: "0",
    accepted_write_lsn: "0",
  };
}
