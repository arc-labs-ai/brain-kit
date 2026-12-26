# Brain knowledge

A statement is a subject–predicate–object claim. A relation is a typed edge
between two entities. Use the connected space for reads, endpoints and
supporting memories. Check `whoami` when the target is uncertain. For read
failures, check the space and id, correct invalid filters or cursors, and stop
if the scope is unavailable. An empty page or missing row alone cannot establish
that a claim is false.

The tool definitions are in `brain-mcp/src/server/tools/knowledge.ts:172`.
Read projections are in `brain-mcp/src/server/brief.ts:298` and shared
argument rules are in `brain-mcp/src/server/schema.ts:40`.

## `list_statements`

Audit claims in the connected space. Start with `{}` or pass optional
`subject` (entity UUID), `predicate` (qualified `namespace:name`), `kind`
(see statement fields below), `min_confidence` (0–1), `only_current`
(boolean, default true), `include_tombstoned` (boolean), `limit` (integer
1–1000), `cursor`, and `detail` (`brief` or `full`). Read `statements` and
reuse the returned `next_cursor` with the same filters until it is absent.
Use `only_current: false` for superseded claims. If claims disagree, compare
their evidence and prefer what the
user stated over what an agent recorded, regardless of recency.

## `get_statement`

Read a single claim by `{statement_id}`. Optional `follow_supersession`
defaults to true. Set it to false to inspect the exact version, and set
`detail: "full"` to see supporting memory ids in `evidence`. Use those ids
to inspect the source before acting on a correction.

## `get_relation`

Inspect a typed edge and its endpoints using `{relation_id}`. Optional
`follow_supersession` defaults to true. Set it to false for the exact version.
Use `detail: "full"` for additional record and evidence fields when tracing
an edge.

## `statement_history`

Trace a claim's supersession chain oldest first using `{statement_id}` for
any version. Optional fields are `limit` (integer 1–1000), `cursor`,
`include_tombstoned` (boolean), and `detail` (`brief` or `full`). Read
`items` and follow `next_cursor` with the same arguments. Compare evidence
when two claims are current and have no supersession link between them.

## Authoring fields

- Statements require `kind` (`fact`, `preference`, `event`, `attribute`,
  `relation`, or `directive`), `subject` (entity UUID), `predicate`
  (`namespace:name`), and `object`. A reference is `{kind, id}` with kind
  `entity`, `statement` (UUIDs), or `memory` (decimal string). A literal is
  `{kind:"value", value:{type, value}}` with type `text` (string),
  `integer` (safe integer), `float` (number), `bool` (boolean),
  `unix_nanos` (instant), or `blob` (lowercase hex bytes). Only event
  statements can set optional `event_at_unix_nanos`.
- Relations require `relation_type` (`namespace:name`), `from_entity` and
  `to_entity` (UUIDs). The tool schema accepts optional `evidence` (memory
  ids) and `properties` (lowercase hex bytes). In a created space, supply
  evidence and omit properties.
- Both accept optional `confidence` (0–1), `session_id` (non-negative
  integer), `valid_from_unix_nanos` (defaults to now), and
  `valid_to_unix_nanos` (omit for open-ended validity). Prefer ISO-8601
  instants with an offset for nanosecond fields. Exact decimal strings and
  non-negative whole JSON numbers also pass the tool's instant parser.

## `create_statement`

Assert an exact claim backed by an existing memory. Send the statement fields
plus required `evidence` (1–8 distinct active decimal-string memory ids).
Optional `end_user_subject` sets the end user for this call and defaults to
the connection's subject. Keep the returned statement id. If validation
fails, check the object tag/type, qualified predicate and evidence in this
space. After an ambiguous outcome, look for the claim and verify its evidence
before sending another create.

## `create_relation`

Assert a declared edge when you know both endpoints and have supporting
memories. Send the relation fields with 1–8 distinct active memory ids in
`evidence` on a created space. Optional `subject` sets the end user for the
call and defaults to the connection's subject. Keep the returned relation id.
On rejection, check the declaration, endpoint types and evidence. After an
ambiguous outcome, inspect the endpoint's relations before sending another
create.

## Correcting a claim in a created space

Direct supersede, delete and retract operations below are refused on a created
space. Stop on that refusal and use the source-memory workflow for corrections.

1. Locate the memory that states the wrong fact and identify its duplicates.
2. If another memory already states the right fact, `forget` the wrong one
   by id and each id listed under its `collapsed`. Otherwise `remember` the
   right fact with the appropriate end-user `subject` and those ids as `"replaces": ["<id>", ...]`.
   State the fact, never that an earlier memory was wrong. See the
   `brain-memory` guide for replacement limits and verification.
3. Verify the memory change before reporting success or asserting a new typed
   claim. If a `forget` is refused or fails, report the incomplete correction.

## `supersede_statement`

Where supported, send `statement_id` plus the full replacement statement
fields and optional `evidence` (array of memory ids). Use this when a claim
changed and its historical chain should survive. Verify the new current
version. After a timeout, read the chain before retrying. On exact-space
refusal, use the source-memory correction above.

## `delete_statement`

Where supported, tombstone a claim for audit using `{statement_id}` with
optional `reason` and `message` (string). The retirement reasons for this
tool, retraction and relation deletion are `source_memory_forgotten`,
`user_request` (default), `schema_invalidation`, and `extractor_retraction`.
Verify tombstone state before reporting success. On exact-space refusal,
stop and explain that the direct deletion is unavailable.

## `retract_statement`

Where supported, mark a claim for delayed removal using `{statement_id}`
with optional retirement `reason` and `message`. A receipt with
`will_zero_at_unix_nanos` schedules removal. The worker is off by default and
the tool describes a 30-day wait. If the space refuses retraction, stop.
Rotate leaked credentials promptly and treat the retraction receipt as
insufficient evidence of erasure.

## `supersede_relation`

Where supported, correct a typed edge using `relation_id` plus the full
replacement relation fields. Verify the new edge and its chain links. After
a timeout, inspect the edge before retrying. On exact-space refusal, correct
the supporting memory using the workflow above.

## `delete_relation`

Where supported, tombstone an edge with `{relation_id}` and optional
retirement `reason` and `message`. Verify tombstone state before reporting
success. On exact-space refusal, stop and explain that direct deletion is
unavailable.
