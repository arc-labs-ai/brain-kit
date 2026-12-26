# Every Brain tool, by job

**Generated** by `scripts/build-tool-index.mjs` from the tools `@brain-db/mcp` 0.4.3
registers. Do not hand-edit.

Each entry links to the owning skill section for the exact call and recovery.
A note on a created space says what brain-db refuses or reads elsewhere there.

**59 tools** on a hosted (HTTP) server. A local stdio server adds the
2 marked _stdio only_, 61 in all.

## Store and retrieve — `brain-memory`

- **`remember`** — Store what a FUTURE session would need. [Guide](../../brain-memory/references/guide.md#remember).
- **`recall`** — Answer a question with ranked `memories` of {memory_id, text, creator?, at, similarity}. [Guide](../../brain-memory/references/guide.md#recall).
- **`forget`** — Delete ONE memory by id: wrong, private or noise. [Guide](../../brain-memory/references/guide.md#forget).
- **`list_memories`** — Page through stored memories, newest first, for BROWSING or an audit. [Guide](../../brain-memory/references/guide.md#list_memories).
- **`inspect_memory`** — Read ONE memory. [Guide](../../brain-memory/references/guide.md#inspect_memory).
- **`memory_lifecycle`** — `restore` undoes a soft `forget` within the restore window. [Guide](../../brain-memory/references/guide.md#memory_lifecycle).
- **`list_speakers`** — Who is mentioned or remembered in this space: one page of the speakers' names, `{data: [{name}], meta}`. [Guide](../../brain-memory/references/guide.md#list_speakers).
- **`memory_feedback`** — After a `recall`, report which memories you `used`, which you did not (`not_used`) and which were `wrong`: `wrong` is only for a memory whose content is false. [Guide](../../brain-memory/references/guide.md#memory_feedback).
- **`materialize_directives`** — Stored directives as a system-prompt block. On a created space it reads the namespace store, not the space. [Guide](../../brain-memory/references/guide.md#materialize_directives).
- **`encode_vector`** — Store a memory with a program-computed embedding; agents use `remember`. Refused on a created space. [Guide](../../brain-memory/references/guide.md#encode_vector).

## Reason over what is held — `brain-memory`

- **`plan`** — Find a route from a start state to a goal over stored facts. On a created space it reads the namespace store, not the space. [Guide](../../brain-memory/references/guide.md#plan).
- **`reason`** — Infer what follows from an observation, given what is stored. On a created space it reads the namespace store, not the space. [Guide](../../brain-memory/references/guide.md#reason).

## Entities — `brain-entities`

- **`create_entity`** — Declare an entity you will query across (person, service, repo). [Guide](../../brain-entities/references/guide.md#create_entity).
- **`list_entity_types`** — Entity types by name, with the numeric `entity_type_id` other tools take. [Guide](../../brain-entities/references/guide.md#list_entity_types).
- **`list_entities`** — Page through the entities of one type, by name. [Guide](../../brain-entities/references/guide.md#list_entities).
- **`resolve_entity`** — Find an entity by exact name or alias (case-insensitive). On a created space `allow_create` is refused (`ENTITY_RESOLVE is not supported on an exact space`). [Guide](../../brain-entities/references/guide.md#resolve_entity).
- **`get_entity`** — One entity by id: names, type, attributes. [Guide](../../brain-entities/references/guide.md#get_entity).
- **`traverse_entity`** — Walk out from an entity along its relations: "what depends on this". [Guide](../../brain-entities/references/guide.md#traverse_entity).
- **`entity_relations`** — The relations on one entity, without walking further. [Guide](../../brain-entities/references/guide.md#entity_relations).
- **`update_entity`** — Replace an entity's name, aliases and attributes WHOLESALE; for a name alone, rename_entity. Refused on a created space. [Guide](../../brain-entities/references/guide.md#update_entity).
- **`rename_entity`** — Give an entity a new canonical name, keeping the old one as an alias (update_entity would drop it). Refused on a created space. [Guide](../../brain-entities/references/guide.md#rename_entity).
- **`merge_entities`** — Fold a duplicate entity into another, on clear evidence only. Refused on a created space. [Guide](../../brain-entities/references/guide.md#merge_entities).
- **`unmerge_entity`** — Undo merge_entities. Refused on a created space. [Guide](../../brain-entities/references/guide.md#unmerge_entity).
- **`delete_entity`** — Tombstone an entity. Refused on a created space. [Guide](../../brain-entities/references/guide.md#delete_entity).

## Graph edges — `brain-entities`

- **`link`** — Connect two memories with a typed edge; `unlink` removes it. [Guide](../../brain-entities/references/guide.md#link).
- **`unlink`** — Remove a typed edge between two memories. [Guide](../../brain-entities/references/guide.md#unlink).
- **`graph`** — A page of the entity graph: entities and their relations. [Guide](../../brain-entities/references/guide.md#graph).

## Statements and relations — `brain-knowledge`

- **`list_statements`** — Page through the facts extracted from memories, for auditing. [Guide](../../brain-knowledge/references/guide.md#list_statements).
- **`get_statement`** — One statement by id, at its current version. [Guide](../../brain-knowledge/references/guide.md#get_statement).
- **`get_relation`** — One relation by id, with its two endpoints. [Guide](../../brain-knowledge/references/guide.md#get_relation).
- **`statement_history`** — A claim's supersession chain, oldest first. On a created space a chain grows only where the server reports supersession. [Guide](../../brain-knowledge/references/guide.md#statement_history).
- **`create_statement`** — Assert a claim directly. On a created space `evidence` must name 1-8 active memory ids. [Guide](../../brain-knowledge/references/guide.md#create_statement).
- **`supersede_statement`** — Replace a claim with a corrected one, keeping the chain. Refused on a created space. [Guide](../../brain-knowledge/references/guide.md#supersede_statement).
- **`delete_statement`** — Tombstone a claim, kept for audit; to correct one, supersede_statement. Refused on a created space. [Guide](../../brain-knowledge/references/guide.md#delete_statement).
- **`retract_statement`** — Mark a claim for removal by a worker that is off by default and waits 30 days: NOT for erasing a secret. Refused on a created space. [Guide](../../brain-knowledge/references/guide.md#retract_statement).
- **`create_relation`** — Assert a declared typed edge between two entities. [Guide](../../brain-knowledge/references/guide.md#create_relation).
- **`supersede_relation`** — Replace an edge with a corrected one, keeping the chain. Refused on a created space. [Guide](../../brain-knowledge/references/guide.md#supersede_relation).
- **`delete_relation`** — Tombstone a typed edge between entities. Refused on a created space. [Guide](../../brain-knowledge/references/guide.md#delete_relation).

## Schema — `brain-schema`

- **`get_schema`** — The declared schema document and its version. [Guide](../../brain-schema/references/guide.md#get_schema).
- **`validate_schema`** — Check a schema document without storing it. [Guide](../../brain-schema/references/guide.md#validate_schema).
- **`upload_schema`** — Add declarations to the schema. [Guide](../../brain-schema/references/guide.md#upload_schema).
- **`list_schema_versions`** — Page through the schema's version history. [Guide](../../brain-schema/references/guide.md#list_schema_versions).
- **`list_extractors`** — The extractors that read each new memory, and what they may produce. [Guide](../../brain-schema/references/guide.md#list_extractors).
- **`drop_schema_type`** — Remove one declared predicate or relation type (entity types cannot be dropped). [Guide](../../brain-schema/references/guide.md#drop_schema_type).
- **`replace_schema`** — Replace the whole schema; omitted declarations are removed with their rows. [Guide](../../brain-schema/references/guide.md#replace_schema).

## Identity and capability — `brain-workspace`

- **`whoami`** — The namespace and space this connection runs as. [Guide](../../brain-workspace/references/guide.md#whoami).
- **`capabilities`** — This deployment's limits and enabled extractor tiers. [Guide](../../brain-workspace/references/guide.md#capabilities).
- **`llm_credential_status`** — Whether this workspace has an LLM provider key, for which provider and model. [Guide](../../brain-workspace/references/guide.md#llm_credential_status).
- **`verify_llm_credential`** — Re-check the registered provider key with the provider. [Guide](../../brain-workspace/references/guide.md#verify_llm_credential).
- **`put_llm_credential`** — Install this workspace's LLM provider key; without one every write is refused. [Guide](../../brain-workspace/references/guide.md#put_llm_credential). _stdio only._
- **`delete_llm_credential`** — Remove the provider key: EVERY WRITE IS THEN REFUSED until one is registered again. [Guide](../../brain-workspace/references/guide.md#delete_llm_credential). _stdio only._

## Sessions and spaces — `brain-workspace`

- **`create_session`** — Provision a session to file writes under; idempotent on the id. [Guide](../../brain-workspace/references/guide.md#create_session).
- **`list_sessions`** — Read one session by id or page through this space's sessions, most recently active first. [Guide](../../brain-workspace/references/guide.md#list_sessions).
- **`delete_session`** — Retire a session; `hard` erases it. Refused on a created space. [Guide](../../brain-workspace/references/guide.md#delete_session).
- **`list_spaces`** — The spaces this key can see, by id. Lists the namespace store's spaces, not the spaces created with `create_space`. [Guide](../../brain-workspace/references/guide.md#list_spaces).
- **`space_state`** — `state` (default) shows counts and stored bytes for this space. [Guide](../../brain-workspace/references/guide.md#space_state).
- **`create_space`** — Ensure the addressed space exists. [Guide](../../brain-workspace/references/guide.md#create_space).
- **`delete_space`** — Erase this connection's whole space, irreversibly. Refused on a created space. [Guide](../../brain-workspace/references/guide.md#delete_space).
- **`subscribe_events`** — Drain a bounded slice of this space's change feed, including lifecycle transitions and lagged ranges. [Guide](../../brain-workspace/references/guide.md#subscribe_events).

## Query diagnostics — `brain-workspace`

- **`explain_query`** — The plan and estimated cost of a query, without running it; trace_query runs it. [Guide](../../brain-workspace/references/guide.md#explain_query).
- **`trace_query`** — RUN a query and report what each stage cost (explain_query only plans). On a created space it traces the namespace store, not the space. [Guide](../../brain-workspace/references/guide.md#trace_query).
