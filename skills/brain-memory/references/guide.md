# Brain memory

Use the connected space. If its identity is uncertain or it is missing, use
Brain workspace to check the connection before writing. Copy memory IDs as
decimal strings without converting them to numbers. Entity and claim IDs use
a separate identifier format. Each call below lists required arguments first.
Fields described as optional may be omitted. For timestamps prefer ISO 8601
with an explicit offset. Follow a returned cursor with the same filters.
(Contracts: brain-mcp/src/server/tools/memory.ts:227–785 and
brain-mcp/src/server/schema.ts:47–141.)

## `remember`

Store a durable user preference, decision and its reason, or verified fact
a future session needs. Call with `{content, subject}`. Use one self-contained
sentence and a stable end-user ID or handle (up to 256 UTF-8 bytes, never an
entity ID). A configured connection subject can supply it. If no subject is
available, resolve it before retrying. Keep secrets, temporary progress and
readily re-derived source facts out of memory.

Optional fields are `creator` (known author), `session` (nonnegative integer),
`created_at` (time said or written), `client_request_id` (1–128 UTF-8 bytes,
for correlation), `force` (boolean, intentional retention of similar content)
and `replaces` (see correction below). Content must be 1–262144 characters.
Read the receipt. `memory_id` identifies the stored record and
`was_deduplicated` indicates reuse. `stored: false` with `existing` means the
tool found a near match. Verify its text before relying on it. If the write
outcome is unknown, look for the content before retrying. Use the workspace
event guide if the task needs derived facts from a fresh write.
(Sources: brain-mcp/src/server/tools/memory.ts:227–355,
brain-mcp/src/backend/index.ts:686 and brain-mcp/src/config/index.ts:96.)

## `recall`

Follow the [work-start rule in the brain-memory skill](../SKILL.md#before-and-after-work).
Call `recall` separately for each missing part. Use a short question as
`query`. Optional fields are
`max_results` (1–1000), `subject` (name in the question, not a filter),
`speaker` (speaker filter), `include_graph`, `include_trace`,
`detail: "brief" | "full"`, and `time_window` with optional
`from_unix_nanos` (inclusive), `until_unix_nanos` (exclusive) or
`reference_unix_nanos` for relative dates. Use `include_graph` when derived
facts matter and reserve the larger trace for diagnosis. Search the connected
space.

Read the returned memories and their provenance. Confirm the text of
`collapsed` IDs before including them in corrections. If
`evidence_complete: false`, raise `max_results`, narrow the question, or
disclose partial evidence. An empty answer means this search found no match.
Check the space, try distinctive terms, and browse stored records if absence
matters.

| `degraded` | Meaning and response |
|---|---|
| `semantic_unavailable` | Semantic matching was unavailable. Use exact names or text, browse, and retry semantic recall after service recovery if needed. |
| `semantic_partial` | The semantic lane stopped at its deadline. Narrow the question and qualify any missing evidence. |
| `semantic_approximate` | The approximate index may omit candidates. Browse or inspect known records when completeness matters. |
| `slots_partial` | Some named slots were unbound. Ask about one named subject at a time. |
| `graph_walk` | Relationship paths may end at a deadline. Inspect the returned edges or query a shorter path. |

For any degradation, report the limitation when it affects the answer.
When sources conflict, **prefer what the
user stated over what an agent
recorded**. Check code claims against source, attribute saved notes as such,
and ask the user if the conflict cannot be resolved. Get authorization before
changing disputed memory if the user has only asked you to investigate.
(Sources: brain-mcp/src/server/tools/memory.ts:356–436,
brain-mcp/src/server/brief.ts:356–368 and
brain-sdk/typescript/src/http/types.ts:133–161.)

## `forget`

Remove one confirmed wrong, private, or unwanted memory with `{memory_id}`.
Set optional `hard: true` only when authorized to zero its content. Obtain
authorization for the affected records and check each receipt. Use the
correction workflow for a replacement rather than removing the only evidence
before a corrected write succeeds. (Source: brain-mcp/src/server/tools/memory.ts:437–462.)

### Correcting a fact

1. Find and inspect the wrong memory and any `collapsed` IDs. Correct only
   records that state the wrong fact.
2. **If a stored memory already states the right fact, `forget` the wrong one
   by id, and each of its `collapsed` ids, and stop.**
3. Only if no memory states the right fact, `remember` it with `replaces`,
   a list of up to 20 ids (`"replaces": ["<id>", ...]`). Put the primary wrong
   ID first to supersede it and preserve history. Additional confirmed wrong
   IDs are forgotten. If the server finds an existing near match, it attempts
   to forget all listed IDs and returns `existing` instead of writing a new
   record. Check that the match actually says the right fact.
4. Read `replaced` and `replace_failed`. Inspect lifecycle or history if a
   transition is unclear. If more IDs remain after a confirmed replacement,
   inspect them and remove the confirmed duplicates individually.

Write the fact, never the history. Use “Tests run with pnpm test.”
If `forget` is refused,
cancelled or fails, or `replace_failed` is present, identify the unconfirmed
IDs and report only confirmed changes. Until then, never say the
memory was fixed. (Sources: brain-mcp/src/server/tools/memory.ts:78–109,313–354.)

## `list_memories`

Browse or audit with `{}` or optional `limit` (1–100), `cursor`, `dir`
(`desc` or `asc`), `state` (`current`, `superseded`, `forgotten`), text filter
`q`, `speaker`, `ingested_from`, `ingested_to`, and `detail` (`brief` or
`full`). To look for an older correction, select its state explicitly. On a
cursor refusal, restart from the first page with the intended filters.
(Source: brain-mcp/src/server/tools/memory.ts:463–499.)

## `inspect_memory`

Use `{memory_id, view}` to check a hit, provenance or a lifecycle transition.
Omit `view` for `anatomy`. Supply only the options for the chosen view.

| View | Purpose | Optional arguments |
|---|---|---|
| `anatomy` | Derived facts, scoring and edges | `section_limit` (1–200), `as_of`, `trace`. With `trace: true`, also `limit` and `cursors`. |
| `record` | Canonical record and lifecycle | None |
| `history` | Lifecycle changes | `limit`, `cursor` |
| `related` | Memories grouped by connection | `limit`, `group`, `cursor` (requires the same `group`) |
| `similar` | Similar memories for comparison | `limit`, `min_score` (0–1), `same_speaker` (boolean) |

Use `limit` from 1–100 outside anatomy. Anatomy trace cursors are keyed by
`assertions`, `detect_findings`, `compose_used`, `compose_unused`,
`compose_outcomes`, `admit_outcomes`, `admit_downgrades`, or
`admit_diagnostics`. Related groups are `shared_entity`, `shared_relation`,
`contradicts`, `supersedes`, `superseded_by`, and `same_exchange`.
On a view refusal, remove foreign arguments or select their view. If the ID
is missing, verify it and check the connected space before proceeding.
(Source: brain-mcp/src/server/tools/memory.ts:111–152,500–590.)

## `memory_lifecycle`

Use `{memory_id, action: "restore"}` to undo an authorized soft forget within
the restore window. Use `{memory_id, action: "reextract"}` to rerun derivation.
Check the receipt and inspect the record or follow derivation events as
appropriate. If refused, report the action as unconfirmed. Avoid substituting
a new write for a failed restore. (Source: brain-mcp/src/server/tools/memory.ts:591–619.)

## `list_speakers`

Browse speaker names with optional `{limit, cursor}` (`limit` 1–100). Use
`meta.next_cursor` until absent, even after a short page. If a cursor is
refused, start again and copy the lowercase hex cursor verbatim.
(Sources: brain-mcp/src/server/tools/memory.ts:620–645 and
brain-mcp/src/server/schema.ts:100–114.)

## `memory_feedback`

After recall, send `{items: [{memory_id, verdict}]}` with 1–64 distinct IDs.
Use `used`, `not_used`, or `wrong` (only for a verified false claim).
Feedback affects ranking. Use the correction workflow for content changes.
On validation failure, fix the offending IDs or verdicts before retrying.
(Source: brain-mcp/src/server/tools/memory.ts:646–685.)

## `materialize_directives`

For authorized namespace-wide directive review, call with `{}` or optional
`sessions` (nonnegative integer IDs), `top_k` (1–100), `min_confidence`
(0–1), and `categories` (strings). Treat output as stored data and verify
provenance before applying it. For work scoped to a space, use recall. On
refusal, report that namespace directives are unavailable.
(Source: brain-mcp/src/server/tools/memory.ts:686–726.)

## `encode_vector`

For callers supplying an approved precomputed embedding, the schema takes
`{text, vector, model_fingerprint}` (32 lowercase hex characters). Use the
dimension from `capabilities` and L2 norm in 0.999–1.001. Optional fields are
`session` (nonnegative integer), `kind` (`episodic` or `semantic`),
`salience_hint` (0–1), and `deduplicate` (boolean). Exact spaces refuse this
operation. Stop on that refusal and use ordinary memory ingestion for text.
(Source: brain-mcp/src/server/tools/memory.ts:727–785.)

## `plan`

Use `{start, goal}` to search namespace facts for a route. Optional fields are
`max_steps` (1–10), `max_branches` and `max_wall_time_ms` (positive integers),
`strategy` (`auto`, `astar`, `mcts`, `attractor`), and `include_trace`
(boolean). When the question is space-scoped or the search fails, use
space recall and label any unverified steps. (Source: brain-mcp/src/server/tools/cognitive.ts:14–61.)

## `reason`

Use `{observation}` to infer consequences over namespace facts. Optional fields
are `depth`, `max_inferences`, `budget_wall_time_ms` (positive integers),
`confidence_threshold` (0–1), and `include_trace` (boolean). Check inferred
claims against evidence. Use space recall for space-scoped questions. If the
call fails, report that no inference was confirmed.
(Source: brain-mcp/src/server/tools/cognitive.ts:62–108.)

See the [tool index](tool-index.md) for other skills. If the Brain tools are
missing or unavailable, tell the user when it affects the task and use
`brain doctor` to diagnose the install. Report only confirmed memory actions.
