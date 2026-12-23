# Every Brain tool, by job

**Generated** by `scripts/build-tool-index.mjs` from the tools `@brain-db/mcp` 0.4.3
registers. Do not hand-edit.

This is for deciding **whether a capability exists**, not for learning how to
use one. Each group names the skill that explains the work it belongs to, and
that skill is where the judgement lives. A note on a created space says what
brain-db refuses or reads elsewhere there.

**58 tools** on a hosted (HTTP) server. A local stdio server adds the
2 marked _stdio only_, 60 in all.

## Store and retrieve — `brain-memory`

- **`remember`** — Store what a FUTURE session would need.
- **`recall`** — Ask a question, get the memories that answer it: `memories` of {memory_id, text, creator?, at, similarity}, best first by Brain's ranking, which weighs more than `similarity`. On a created space nothing is superseded unless the server reports it, and `scope: "namespace"` is refused (`recall requires exactly one space`).
- **`forget`** — Delete ONE memory by id: wrong, private or noise.
- **`list_memories`** — Page through stored memories, newest first, for BROWSING or an audit.
- **`inspect_memory`** — Everything behind ONE memory: extracted facts, provenance, scoring, edges.
- **`list_speakers`** — Who is mentioned or remembered in this space: one page of the speakers' names, `{data: [{name}], meta}`.
- **`memory_feedback`** — After a `recall`, report which memories you `used`, which you did not (`not_used`) and which were `wrong`: `wrong` is only for a memory whose content is false.
- **`materialize_directives`** — Stored directives as a system-prompt block. On a created space it reads the namespace store, not the space.
- **`encode_vector`** — Store a memory with a program-computed embedding; agents use `remember`. Refused on a created space.

## Reason over what is held — `brain-memory`

- **`plan`** — Find a route from a start state to a goal over stored facts. On a created space it reads the namespace store, not the space.
- **`reason`** — Infer what follows from an observation, given what is stored. On a created space it reads the namespace store, not the space.

## Entities — `brain-entities`

- **`create_entity`** — Declare an entity you will query across (person, service, repo).
- **`list_entity_types`** — Entity types by name, with the numeric `entity_type_id` other tools take.
- **`list_entities`** — Page through the entities of one type, by name.
- **`resolve_entity`** — Find an entity by exact name or alias (case-insensitive). On a created space `allow_create` is refused (`ENTITY_RESOLVE is not supported on an exact space`).
- **`get_entity`** — One entity by id: names, type, attributes.
- **`traverse_entity`** — Walk out from an entity along its relations: "what depends on this".
- **`entity_relations`** — The relations on one entity, without walking further.
- **`update_entity`** — Replace an entity's name, aliases and attributes WHOLESALE; for a name alone, rename_entity. Refused on a created space.
- **`rename_entity`** — Give an entity a new canonical name, keeping the old one as an alias (update_entity would drop it). Refused on a created space.
- **`merge_entities`** — Fold a duplicate entity into another, on clear evidence only. Refused on a created space.
- **`unmerge_entity`** — Undo merge_entities. Refused on a created space.
- **`delete_entity`** — Tombstone an entity. Refused on a created space.

## Graph edges — `brain-entities`

- **`link`** — Connect two memories with a typed edge; `unlink` removes it.
- **`unlink`** — Remove a typed edge between two memories.
- **`graph`** — A page of the entity graph: entities and their relations.

## Statements and relations — `brain-knowledge`

- **`list_statements`** — Page through the facts extracted from memories, for auditing.
- **`get_statement`** — One statement by id, at its current version.
- **`get_relation`** — One relation by id, with its two endpoints.
- **`statement_history`** — A claim's supersession chain, oldest first. On a created space a chain grows only where the server reports supersession.
- **`create_statement`** — Assert a claim directly. On a created space `evidence` must name 1-8 active memory ids.
- **`supersede_statement`** — Replace a claim with a corrected one, keeping the chain. Refused on a created space.
- **`delete_statement`** — Tombstone a claim, kept for audit; to correct one, supersede_statement. Refused on a created space.
- **`retract_statement`** — Mark a claim for removal by a worker that is off by default and waits 30 days: NOT for erasing a secret. Refused on a created space.
- **`create_relation`** — Assert a declared typed edge between two entities.
- **`supersede_relation`** — Replace an edge with a corrected one, keeping the chain. Refused on a created space.
- **`delete_relation`** — Tombstone a typed edge between entities. Refused on a created space.

## Schema — `brain-schema`

- **`get_schema`** — The declared schema document and its version.
- **`validate_schema`** — Check a schema document without storing it.
- **`upload_schema`** — Add declarations to the schema.
- **`list_schema_versions`** — Page through the schema's version history.
- **`list_extractors`** — The extractors that read each new memory, and what they may produce.
- **`drop_schema_type`** — Remove one declared predicate or relation type (entity types cannot be dropped).
- **`replace_schema`** — Replace the whole schema; omitted declarations are removed with their rows.

## Identity and capability — `brain-workspace`

- **`whoami`** — The namespace and space this connection runs as.
- **`capabilities`** — This deployment's limits and enabled extractor tiers.
- **`llm_credential_status`** — Whether this workspace has an LLM provider key, for which provider and model.
- **`verify_llm_credential`** — Re-check the registered provider key with the provider.
- **`put_llm_credential`** — Install this workspace's LLM provider key; without one every write is refused. _stdio only._
- **`delete_llm_credential`** — Remove the provider key: EVERY WRITE IS THEN REFUSED until one is registered again. _stdio only._

## Sessions and spaces — `brain-workspace`

- **`create_session`** — Provision a session to file writes under; idempotent on the id.
- **`list_sessions`** — This space's sessions, most recently active first.
- **`delete_session`** — Retire a session; `hard` erases it. Refused on a created space.
- **`list_spaces`** — The spaces this key can see, by id. Lists the namespace store's spaces, not the spaces created with `create_space`.
- **`space_state`** — Counts (memories, entities, relations, sessions) and stored bytes for the space this call addresses.
- **`create_space`** — Ensure this connection's space exists; rarely needed, as first use creates it.
- **`delete_space`** — Erase this connection's whole space, irreversibly. Refused on a created space.
- **`subscribe_events`** — Drain a bounded slice of this space's change feed, including lifecycle transitions and lagged ranges.

## Query diagnostics — `brain-workspace`

- **`explain_query`** — The plan and estimated cost of a query, without running it; trace_query runs it.
- **`trace_query`** — RUN a query and report what each stage cost (explain_query only plans). On a created space it traces the namespace store, not the space.
