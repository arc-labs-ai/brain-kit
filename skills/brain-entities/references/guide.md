# Brain entities

Recall context before graph work. Prefer user-stated facts and verify recalled
claims about code from source. After work, retain durable facts through Brain
memory. Prose ingestion can derive graph records. Use explicit writes for
requested structured data, and verify referenced objects in the connected
space. Copy returned entity, relation and statement IDs verbatim. Memory
evidence uses decimal-string memory IDs.

Each call lists required arguments first. A field described as optional can
be omitted. Use the same filters with a returned cursor and continue until
the cursor is absent. Timestamp arguments can use ISO 8601 with an explicit
offset. Use `detail: "full"` on reads that expose it when more fields are
needed. If the connection is wrong, resolve it before writing. On mutation
failure inspect current state before deciding whether to retry, and report
only confirmed changes.
(Sources: brain-mcp/src/server/schema.ts:47–124 and
brain-mcp/src/server/brief.ts:19–25.)

## `list_entity_types`

Find the numeric type ID before a typed search or explicit creation. Call
with `{}` or optional `limit` (1–200) and lowercase hex `cursor` from
`meta.next_cursor`. If the expected type is absent after paging, consult
Brain schema before creating an entity. On cursor refusal restart the list.
(Source: brain-mcp/src/server/tools/entities.ts:54–74.)

## `resolve_entity`

Match an exact canonical name or alias case-insensitively with
`{candidate_name}`. Try observed aliases and optionally supply `type_hint`
(positive numeric type ID) and `resolution_context` (disambiguating text).
Use `resolved` results. For `ambiguous`, inspect `candidate_ids`, refine the
type or context, or ask the user. A `not_found` result is an exact-match miss.
Check variants and browse the type before creating. If the name was just
ingested, check derivation status through Brain workspace. Omit optional
`allow_create` on a created space. If it is refused, retry as a read.
(Source: brain-mcp/src/server/tools/entities.ts:127–175.)

## `list_entities`

Browse one type with `{entity_type_id}`. Optional fields are `limit` (1–1000),
`cursor`, `prefix` (canonical name), `mention_count_min` (nonnegative integer),
`include_tombstoned`, `include_merged`, and `detail` (`brief` or `full`).
For an uncertain match, compare names and aliases across pages. If a cursor is
refused, restart with the intended filters.
(Source: brain-mcp/src/server/tools/entities.ts:75–126.)

## `get_entity`

Read names, type and attributes with `{entity_id}` and optional `detail`
(`brief` or `full`). Use it to check a candidate before relying on its
identity. If the ID is missing, re-resolve the name and verify the space.
(Source: brain-mcp/src/server/tools/entities.ts:176–198.)

## `create_entity`

Create a typed object after resolving names and checking existing members
of the type. Call with `{entity_type_id, canonical_name, subject}` and optional
`aliases` (nonempty strings for known alternatives). Use the stable end-user
subject or the configured subject. Stop if a candidate is still ambiguous.
Include known aliases at creation because exact-space entity edits are
refused. Check the returned ID. If the subject is missing, establish the
correct one before retrying. If the outcome is unknown, resolve and check the
record before retrying.
(Sources: brain-mcp/src/server/tools/entities.ts:22–53,284–343 and
brain-mcp/src/server/schema.ts:138–154.)

## `entity_relations`

Read one hop with `{entity_id}`. Optional fields are `limit` (1–1000),
`cursor`, `direction` (`from` by default, or `to`), `relation_type`
(`namespace:name`), `as_of_unix_nanos`, `include_superseded`,
`include_tombstoned`, and `detail` (`brief` or `full`). Read both
directions if the endpoint role is unknown. If no edges appear, check
direction, filters and later pages before concluding.
(Source: brain-mcp/src/server/tools/entities.ts:242–280.)

## `traverse_entity`

Find paths from `{entity_id}`. Optional fields are `direction` (`outgoing`,
`incoming`, `both`), `relation_types` (array of `namespace:name`),
`max_depth` (1–5), `max_nodes` (1–1000), `as_of_unix_nanos`,
`include_qualified` (any polarity or modality), and `include_superseded`.
When evidence is incomplete, narrow the relation types or inspect individual
edges. Use the one-hop read to compare alternate edges to the same target.
(Source: brain-mcp/src/server/tools/entities.ts:199–241.)

## `graph`

Browse graph pages with `{}` or optional `limit` (scan budget 1–500),
`cursor`, `include_statements`, `include_memories`, `include_memory_edges`
(requires `include_memories: true`), `include_tombstoned`, and
`as_of_unix_nanos`. A page may contain fewer rows than the scan budget.
Follow `next_cursor` before drawing conclusions from a short page.
(Source: brain-mcp/src/server/tools/graph.ts:87–130.)

## `link`

Connect two confirmed memory IDs in source-to-target order with
`{source, target, kind}` and optional `weight` (default 1). Use a bare kind
from `caused`, `followed_by`, `derived_from`, `similar_to`, `contradicts`,
`supports`, `references`, or `part_of`. Weight is 0–1 except for
`contradicts`, which accepts −1–1. On refusal verify IDs, endpoint order and
kind before retrying. If the outcome is unknown, inspect the memories before
claiming an edge was added.
(Source: brain-mcp/src/server/tools/graph.ts:16–62.)

## `unlink`

Remove a confirmed memory edge with `{source, target, kind}`, keeping the
original endpoint order and bare kind. If refused, verify the edge in the
connected space and report removal as unconfirmed.
(Source: brain-mcp/src/server/tools/graph.ts:63–86.)

## `update_entity`

For a full replacement where supported, send `{entity_id, canonical_name}`
with optional `aliases` (complete list) and `attributes` (lowercase hex).
Omission clears those fields. Exact spaces refuse this operation. Stop and
report the refused edit. (Source: brain-mcp/src/server/tools/entities.ts:284–318.)

## `rename_entity`

Where supported, change a canonical name and retain the old name as an alias
with `{entity_id, new_canonical_name}`. Exact spaces refuse this operation.
Report the current name and stop. (Source: brain-mcp/src/server/tools/entities.ts:319–343.)

## `merge_entities`

When clear evidence identifies duplicates and merging is supported, call
`{survivor_entity_id, merged_entity_id}` with optional `confidence` (0–1)
and `reason` (audit text). Exact spaces refuse merging. Report the duplicate,
keep both IDs, and disambiguate subsequent reads.
(Source: brain-mcp/src/server/tools/entities.ts:344–375.)

## `unmerge_entity`

Where supported, undo a merge with `{entity_id}` using the absorbed entity's
ID. Exact spaces refuse this operation. Stop and report that the merge was
not undone. (Source: brain-mcp/src/server/tools/entities.ts:376–399.)

## `delete_entity`

Where supported and authorized, tombstone an entity with `{entity_id}` and
optional `reason` (audit text). Exact spaces refuse tombstoning. Report the
refusal. If the issue is a wrong source fact, follow Brain memory's correction
workflow and verify its result independently of the entity.
(Source: brain-mcp/src/server/tools/entities.ts:400–424.)

## Claims about entities

Use Brain knowledge to inspect, assert or correct statements and typed
relations between entities. Use its evidence rules for direct assertions.
Use Brain memory to correct the underlying prose when the source itself is
wrong. An entity lifecycle edit is a separate operation from correcting a
claim about that entity.
