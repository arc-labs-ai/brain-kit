# Every Brain tool, by job

**Generated** by `scripts/build-tool-index.mjs` from the tools `@brain-db/mcp` 0.4.3
registers. Do not hand-edit.

Each entry links to the owning skill section for the exact call and recovery.
A note on a created space says what brain-db refuses or reads elsewhere there.

**59 tools** on a hosted (HTTP) server. A local stdio server adds the
2 marked _stdio only_, 61 in all.

## Store and retrieve — `brain-memory`

- **`remember`** — Save durable decisions, reasons, constraints, conventions or ownership in one existing space. [Guide](../../brain-memory/references/guide.md#remember).
- **`recall`** — Find ranked `memories` in one existing space ({memory_id, text, creator?, at, similarity}). [Guide](../../brain-memory/references/guide.md#recall).
- **`forget`** — Soft-delete by default in the selected space. [Guide](../../brain-memory/references/guide.md#forget).
- **`list_memories`** — Browse one existing space in creation order (newest first by default). [Guide](../../brain-memory/references/guide.md#list_memories).
- **`inspect_memory`** — Inspect a memory in the selected space. [Guide](../../brain-memory/references/guide.md#inspect_memory).
- **`memory_lifecycle`** — In the selected space, `restore` undoes soft forget within the restore window. [Guide](../../brain-memory/references/guide.md#memory_lifecycle).
- **`list_speakers`** — List speakers of current memories in one existing space (stable order). [Guide](../../brain-memory/references/guide.md#list_speakers).
- **`memory_feedback`** — Rate 1 to 64 distinct `recall` IDs in the selected space: `used`, `not_used` or `wrong` (false content only). [Guide](../../brain-memory/references/guide.md#memory_feedback).
- **`materialize_directives`** — Format the selected space's current textual preferences for a system prompt. On a created space it reads the namespace store, not the space. [Guide](../../brain-memory/references/guide.md#materialize_directives).
- **`encode_vector`** — Store a precomputed embedding. Refused on a created space. [Guide](../../brain-memory/references/guide.md#encode_vector).

## Reason over what is held — `brain-memory`

- **`plan`** — Find a path to a goal from facts in one existing space. On a created space it reads the namespace store, not the space. [Guide](../../brain-memory/references/guide.md#plan).
- **`reason`** — Infer consequences of an observation from evidence in one existing space. On a created space it reads the namespace store, not the space. [Guide](../../brain-memory/references/guide.md#reason).

## Entities — `brain-entities`

- **`create_entity`** — Create a declared entity in the selected space. [Guide](../../brain-entities/references/guide.md#create_entity).
- **`list_entity_types`** — List entity types in the selected space by qualified name, with numeric ids. [Guide](../../brain-entities/references/guide.md#list_entity_types).
- **`list_entities`** — List one type in the selected space in id order. [Guide](../../brain-entities/references/guide.md#list_entities).
- **`resolve_entity`** — Resolve in the selected space. On a created space `allow_create` is refused (`ENTITY_RESOLVE is not supported on an exact space`). [Guide](../../brain-entities/references/guide.md#resolve_entity).
- **`get_entity`** — Read by id in the selected space. [Guide](../../brain-entities/references/guide.md#get_entity).
- **`traverse_entity`** — Walk relations in the selected space, at most one path per target. [Guide](../../brain-entities/references/guide.md#traverse_entity).
- **`entity_relations`** — List direct relations in the selected space. [Guide](../../brain-entities/references/guide.md#entity_relations).
- **`update_entity`** — Record spellings and set attributes in the selected space. Refused on a created space, where the graph is written only by extraction, `create_entity` and `create_relation`. [Guide](../../brain-entities/references/guide.md#update_entity).
- **`rename_entity`** — Set the canonical name, keeping the old one as an alias, in the selected space. Refused on a created space, where the graph is written only by extraction, `create_entity` and `create_relation`. [Guide](../../brain-entities/references/guide.md#rename_entity).
- **`merge_entities`** — Fold a duplicate into a distinct surviving entity in the same space. Refused on a created space, where the graph is written only by extraction, `create_entity` and `create_relation`. [Guide](../../brain-entities/references/guide.md#merge_entities).
- **`unmerge_entity`** — Undo a merge in the selected space within its grace period. Refused on a created space, where the graph is written only by extraction, `create_entity` and `create_relation`. [Guide](../../brain-entities/references/guide.md#unmerge_entity).
- **`delete_entity`** — Tombstone an entity in the selected space, removing it from name resolution. Refused on a created space, where the graph is written only by extraction, `create_entity` and `create_relation`. [Guide](../../brain-entities/references/guide.md#delete_entity).

## Graph edges — `brain-entities`

- **`link`** — Create or replace a typed edge for two distinct live memories in the selected space. [Guide](../../brain-entities/references/guide.md#link).
- **`unlink`** — Remove a typed edge between distinct memories in the selected space. [Guide](../../brain-entities/references/guide.md#unlink).
- **`graph`** — Export one graph page from the selected space. [Guide](../../brain-entities/references/guide.md#graph).

## Statements and relations — `brain-knowledge`

- **`list_statements`** — List authored and extracted claims in the selected space. [Guide](../../brain-knowledge/references/guide.md#list_statements).
- **`get_statement`** — Read a claim in the selected space by id. [Guide](../../brain-knowledge/references/guide.md#get_statement).
- **`get_relation`** — Read a relation in the selected space by id. [Guide](../../brain-knowledge/references/guide.md#get_relation).
- **`statement_history`** — List a claim's supersession chain in the selected space, oldest first. On a created space a chain grows only where the server reports supersession. [Guide](../../brain-knowledge/references/guide.md#statement_history).
- **`create_statement`** — Assert a claim in the selected space. On a created space `evidence` must name 1-8 active memory ids. [Guide](../../brain-knowledge/references/guide.md#create_statement).
- **`supersede_statement`** — Replace a claim in the selected space, keeping its history. Refused on a created space: correct a claim there by storing the corrected fact with `remember` or asserting it with `create_statement`. [Guide](../../brain-knowledge/references/guide.md#supersede_statement).
- **`delete_statement`** — Tombstone a claim in the selected space and keep the row for audit. Refused on a created space: correct a claim there by storing the corrected fact with `remember` or asserting it with `create_statement`. [Guide](../../brain-knowledge/references/guide.md#delete_statement).
- **`retract_statement`** — Retract a claim in the selected space. Refused on a created space: correct a claim there by storing the corrected fact with `remember` or asserting it with `create_statement`. [Guide](../../brain-knowledge/references/guide.md#retract_statement).
- **`create_relation`** — Assert a declared relation between two distinct live entities in the selected space. [Guide](../../brain-knowledge/references/guide.md#create_relation).
- **`supersede_relation`** — Replace a relation in the selected space and keep its history. Refused on a created space, where the graph is written only by extraction, `create_entity` and `create_relation`. [Guide](../../brain-knowledge/references/guide.md#supersede_relation).
- **`delete_relation`** — Tombstone a relation in the selected space so current traversals stop following it. Refused on a created space, where the graph is written only by extraction, `create_entity` and `create_relation`. [Guide](../../brain-knowledge/references/guide.md#delete_relation).

## Schema — `brain-schema`

- **`get_schema`** — Read the declared schema document and its version. [Guide](../../brain-schema/references/guide.md#get_schema).
- **`validate_schema`** — Check a space schema merge without storing it. [Guide](../../brain-schema/references/guide.md#validate_schema).
- **`upload_schema`** — Merge declarations into an exact space with `scope: "space"`. [Guide](../../brain-schema/references/guide.md#upload_schema).
- **`list_schema_versions`** — List the addressed space’s active schema version only. [Guide](../../brain-schema/references/guide.md#list_schema_versions).
- **`list_extractors`** — Page through visible extractors by qualified name. [Guide](../../brain-schema/references/guide.md#list_extractors).
- **`drop_schema_type`** — Drop a predicate or relation type from an exact space with `scope: "space"`. [Guide](../../brain-schema/references/guide.md#drop_schema_type).
- **`replace_schema`** — Replace the whole schema in an exact space with `scope: "space"`. [Guide](../../brain-schema/references/guide.md#replace_schema).

## Identity and capability — `brain-workspace`

- **`whoami`** — Check the effective namespace, space, and permissions of this connection. [Guide](../../brain-workspace/references/guide.md#whoami).
- **`capabilities`** — Connected shard's extractor tiers, reranking, schema namespaces, and vector dimension. [Guide](../../brain-workspace/references/guide.md#capabilities).
- **`llm_credential_status`** — Show the namespace credential's provider and model. [Guide](../../brain-workspace/references/guide.md#llm_credential_status).
- **`verify_llm_credential`** — Re-check the namespace credential with its provider. [Guide](../../brain-workspace/references/guide.md#verify_llm_credential).
- **`put_llm_credential`** — Verify and install a namespace credential for LLM derivation. [Guide](../../brain-workspace/references/guide.md#put_llm_credential). _stdio only._
- **`delete_llm_credential`** — Remove the namespace credential used for LLM derivation. [Guide](../../brain-workspace/references/guide.md#delete_llm_credential). _stdio only._

## Sessions and spaces — `brain-workspace`

- **`create_session`** — Group memory writes in a new session in this space. [Guide](../../brain-workspace/references/guide.md#create_session).
- **`list_sessions`** — Read by ID or page through sessions in this space, most recently active first. [Guide](../../brain-workspace/references/guide.md#list_sessions).
- **`delete_session`** — Delete a session and forget its memories in this space. Refused on a created space (`SESSION_DELETE is not supported on an exact space`). [Guide](../../brain-workspace/references/guide.md#delete_session).
- **`list_spaces`** — List visible spaces by ID. Lists the namespace store's spaces, not the spaces created with `create_space`. [Guide](../../brain-workspace/references/guide.md#list_spaces).
- **`space_state`** — `state` (default): counts and stored bytes, `unknown` while rebuilding. [Guide](../../brain-workspace/references/guide.md#space_state).
- **`create_space`** — Ensure the addressed space exists. [Guide](../../brain-workspace/references/guide.md#create_space).
- **`delete_space`** — Irreversibly erase the exact space addressed by this connection and all its data. Refused on a created space (`SPACE_DELETE is not supported on an exact space`); nothing is deleted. [Guide](../../brain-workspace/references/guide.md#delete_space).
- **`subscribe_events`** — Drain a bounded batch of space changes, including lifecycle transitions and lagged ranges. [Guide](../../brain-workspace/references/guide.md#subscribe_events).

## Query diagnostics — `brain-workspace`

- **`explain_query`** — Estimate the cost of passage retrieval in one existing space. [Guide](../../brain-workspace/references/guide.md#explain_query).
- **`trace_query`** — Get measured query stage costs. On a created space it traces the namespace store, not the space. [Guide](../../brain-workspace/references/guide.md#trace_query).
