# Every Brain tool, by job

**Generated** by `scripts/build-tool-index.mjs` from the tools `@brain-db/mcp` 0.4.3
registers. Do not hand-edit.

Each entry links to the owning skill section for the exact call and recovery.

**59 tools** on a hosted (HTTP) server. A local stdio server adds the
2 marked _stdio only_, 61 in all.

## Store and retrieve — `brain-memory`

- **`remember`** — Save durable decisions, reasons, constraints, conventions or ownership in one existing space. Silently save one standalone sentence. Exclude secrets, file contents, repo facts and repeats. A near-duplicate check hit returns `existing` without writing. Put the wrong id first in `replaces` to supersede it and retain history. Other ids are soft-forgotten. An existing correction soft-forgets all listed ids. See `replace_failed`. [Guide](../../brain-memory/references/guide.md#remember).
- **`recall`** — Find ranked `memories` in one existing space ({memory_id, text, creator?, at, similarity}). Facts may coexist with corrections. Prefer the user's word and clarify ambiguity. Brief recall of up to 20 results keeps the newest same-claim hit and lists older IDs in `collapsed`. `claims`: up to four per hit. `sets`: members and counts. Truncation reports "budget" with exact `total` or "deadline" with lower bound `total_at_least`. Raise `max_results` if results were cut short. `evidence_complete: false` flags gaps. `degraded` means a memory may be missing (`semantic_partial` timed out, `slots_partial` bound only some named subjects, `semantic_approximate` used an approximate index). Browse with `list_memories`. [Guide](../../brain-memory/references/guide.md#recall).
- **`forget`** — Soft-delete by default in the selected space. If the correction still needs storing, use `remember` with `replaces`. [Guide](../../brain-memory/references/guide.md#forget).
- **`list_memories`** — Browse one existing space in creation order (newest first by default). Page via `next_cursor` (`meta.next_cursor` in full detail). Ask with `recall`. [Guide](../../brain-memory/references/guide.md#list_memories).
- **`inspect_memory`** — Inspect a memory in the selected space. Default `anatomy`: facts, provenance, scores and edges. Trace adds source context, paged assertions and stage receipts. `record`: canonical data and lifecycle. `history`: paged changes. `related`: grouped connections. `similar`: ranked matches. Each view takes only its own options. Anatomy paging requires `trace: true`. [Guide](../../brain-memory/references/guide.md#inspect_memory).
- **`memory_lifecycle`** — In the selected space, `restore` undoes soft forget within the restore window. `reextract` requests fresh extraction. Hard-forgotten memories cannot be restored. [Guide](../../brain-memory/references/guide.md#memory_lifecycle).
- **`list_speakers`** — List speakers of current memories in one existing space (stable order). Page via `meta.next_cursor`. Filter by `speaker` in `recall` or `list_memories`. [Guide](../../brain-memory/references/guide.md#list_speakers).
- **`memory_feedback`** — Rate 1 to 64 distinct `recall` IDs in the selected space: `used`, `not_used` or `wrong` (false content only). Ratings guide ranking. Correct via `remember` and `replaces`. Missing namespace ids are `unknown` and unrecorded. Foreign namespace ids are refused. [Guide](../../brain-memory/references/guide.md#memory_feedback).
- **`materialize_directives`** — Format the selected space's current textual preferences for a system prompt. Omit `sessions`. [Guide](../../brain-memory/references/guide.md#materialize_directives).
- **`encode_vector`** — Store a precomputed embedding. Agents use `remember`. Refused on a created space. Calls without a space fail with space required. [Guide](../../brain-memory/references/guide.md#encode_vector).

## Reason over what is held — `brain-memory`

- **`plan`** — Find a path to a goal from facts in one existing space. [Guide](../../brain-memory/references/guide.md#plan).
- **`reason`** — Infer consequences of an observation from evidence in one existing space. [Guide](../../brain-memory/references/guide.md#reason).

## Entities — `brain-entities`

- **`create_entity`** — Create a declared entity in the selected space. A held canonical name returns the existing entity's id and records the supplied spellings. For read-only lookup use resolve_entity. [Guide](../../brain-entities/references/guide.md#create_entity).
- **`list_entity_types`** — List entity types in the selected space by qualified name, with numeric ids. Default 50, max 200. Use `meta.next_cursor`. [Guide](../../brain-entities/references/guide.md#list_entity_types).
- **`list_entities`** — List one type in the selected space in id order. Default 100. Follow cursor. [Guide](../../brain-entities/references/guide.md#list_entities).
- **`resolve_entity`** — Resolve in the selected space. Exact canonical names take precedence over aliases. `resolved`, `not_found`, or `ambiguous`: narrow `candidate_ids` with type_hint, do not treat it as a miss. Use create_entity to write. `allow_create` — True is refused in an exact space, even on a match. Use create_entity. [Guide](../../brain-entities/references/guide.md#resolve_entity).
- **`get_entity`** — Read by id in the selected space. A merged id resolves to the surviving entity. [Guide](../../brain-entities/references/guide.md#get_entity).
- **`traverse_entity`** — Walk relations in the selected space, at most one path per target. [Guide](../../brain-entities/references/guide.md#traverse_entity).
- **`entity_relations`** — List direct relations in the selected space. Default 100. Follow cursor. [Guide](../../brain-entities/references/guide.md#entity_relations).
- **`update_entity`** — Record spellings and set attributes in the selected space. This replaces existing attributes even on omission. Use rename_entity for canonical identity. [Guide](../../brain-entities/references/guide.md#update_entity).
- **`rename_entity`** — Set the canonical name, keeping the old one as an alias, in the selected space. Use update_entity for spellings or attributes. [Guide](../../brain-entities/references/guide.md#rename_entity).
- **`merge_entities`** — Fold a duplicate into a distinct surviving entity in the same space. Returns the undo grace period. [Guide](../../brain-entities/references/guide.md#merge_entities).
- **`unmerge_entity`** — Undo a merge in the selected space within its grace period. Pass the absorbed entity's id. [Guide](../../brain-entities/references/guide.md#unmerge_entity).
- **`delete_entity`** — Tombstone an entity in the selected space, removing it from name resolution. [Guide](../../brain-entities/references/guide.md#delete_entity).

## Graph edges — `brain-entities`

- **`link`** — Create or replace a typed edge for two distinct live memories in the selected space. [Guide](../../brain-entities/references/guide.md#link).
- **`unlink`** — Remove a typed edge between distinct memories in the selected space. Missing edge: removed: false. [Guide](../../brain-entities/references/guide.md#unlink).
- **`graph`** — Export one graph page from the selected space. Follow next_cursor until absent, even after a short or empty page. [Guide](../../brain-entities/references/guide.md#graph).

## Statements and relations — `brain-knowledge`

- **`list_statements`** — List authored and extracted claims in the selected space. Default 100. Follow cursor. [Guide](../../brain-knowledge/references/guide.md#list_statements).
- **`get_statement`** — Read a claim in the selected space by id. Follows supersession by default. [Guide](../../brain-knowledge/references/guide.md#get_statement).
- **`get_relation`** — Read a relation in the selected space by id. Follows supersession by default. [Guide](../../brain-knowledge/references/guide.md#get_relation).
- **`statement_history`** — List a claim's supersession chain in the selected space, oldest first. Default 100. Follow cursor. [Guide](../../brain-knowledge/references/guide.md#statement_history).
- **`create_statement`** — Assert a claim in the selected space. Use remember first. Cite 1-8 distinct active memories. [Guide](../../brain-knowledge/references/guide.md#create_statement).
- **`supersede_statement`** — Replace a claim in the selected space, keeping its history. Keep its subject and predicate. Contested claims and event replacements are refused. [Guide](../../brain-knowledge/references/guide.md#supersede_statement).
- **`delete_statement`** — Tombstone a claim in the selected space and keep the row for audit. Use supersede_statement to correct. [Guide](../../brain-knowledge/references/guide.md#delete_statement).
- **`retract_statement`** — Retract a claim in the selected space. Returns zeroing timestamp. Reclamation depends on the operator enabling its worker. Requires resolve permission. Prior withdrawal for a different reason returns a conflict. Use supersede_statement to correct. [Guide](../../brain-knowledge/references/guide.md#retract_statement).
- **`create_relation`** — Assert a declared relation between two distinct live entities in the selected space. Evidence is required. Use link for memory edges. [Guide](../../brain-knowledge/references/guide.md#create_relation).
- **`supersede_relation`** — Replace a relation in the selected space and keep its history. Keep its type and endpoints. [Guide](../../brain-knowledge/references/guide.md#supersede_relation).
- **`delete_relation`** — Tombstone a relation in the selected space so current traversals stop following it. [Guide](../../brain-knowledge/references/guide.md#delete_relation).

## Schema — `brain-schema`

- **`get_schema`** — Read the declared schema document and its version. Use the namespace schema if the addressed space has no declaration. A missing schema or version returns 404. A space with no declaration can still store memories. [Guide](../../brain-schema/references/guide.md#get_schema).
- **`validate_schema`** — Check a space schema merge without storing it. Refusals appear in `validation_errors`. [Guide](../../brain-schema/references/guide.md#validate_schema).
- **`upload_schema`** — Merge declarations into an exact space with `scope: "space"`. Changes to existing declarations conflict. [Guide](../../brain-schema/references/guide.md#upload_schema).
- **`list_schema_versions`** — List the addressed space’s active schema version only. [Guide](../../brain-schema/references/guide.md#list_schema_versions).
- **`list_extractors`** — Page through visible extractors by qualified name. [Guide](../../brain-schema/references/guide.md#list_extractors).
- **`drop_schema_type`** — Drop a predicate or relation type from an exact space with `scope: "space"`. A drop can commit with `force: false` and returns `live_rows: 0`. Refuses types in use. [Guide](../../brain-schema/references/guide.md#drop_schema_type).
- **`replace_schema`** — Replace the whole schema in an exact space with `scope: "space"`. Changes to in-use declarations can be refused. Requires `force_drop_existing: true`. [Guide](../../brain-schema/references/guide.md#replace_schema).

## Identity and capability — `brain-workspace`

- **`whoami`** — Check the effective namespace, space, and permissions of this connection. [Guide](../../brain-workspace/references/guide.md#whoami).
- **`capabilities`** — Connected shard's extractor tiers, reranking, schema namespaces, and vector dimension. [Guide](../../brain-workspace/references/guide.md#capabilities).
- **`llm_credential_status`** — Show the namespace credential's provider and model. Missing credential: not found. [Guide](../../brain-workspace/references/guide.md#llm_credential_status).
- **`verify_llm_credential`** — Re-check the namespace credential with its provider. If absent: llm_credential.missing. [Guide](../../brain-workspace/references/guide.md#verify_llm_credential).
- **`put_llm_credential`** — Verify and install a namespace credential for LLM derivation. Success replaces the existing credential. [Guide](../../brain-workspace/references/guide.md#put_llm_credential). _stdio only._
- **`delete_llm_credential`** — Remove the namespace credential used for LLM derivation. Returns whether a credential was deleted. [Guide](../../brain-workspace/references/guide.md#delete_llm_credential). _stdio only._

## Sessions and spaces — `brain-workspace`

- **`create_session`** — Group memory writes in a new session in this space. Existing session: `created: false`. [Guide](../../brain-workspace/references/guide.md#create_session).
- **`list_sessions`** — Read by ID or page through sessions in this space, most recently active first. [Guide](../../brain-workspace/references/guide.md#list_sessions).
- **`delete_session`** — Delete a session and forget its memories in this space. A hard delete is refused under legal hold. [Guide](../../brain-workspace/references/guide.md#delete_session).
- **`list_spaces`** — List visible spaces by ID. Reads namespace data, not space memories; `whoami` names yours. `meta.cross_shard_complete: false` marks a partial list. [Guide](../../brain-workspace/references/guide.md#list_spaces).
- **`space_state`** — `state` (default): counts and stored bytes, `unknown` while rebuilding. `status`: settlement frontier and write failures. [Guide](../../brain-workspace/references/guide.md#space_state).
- **`create_space`** — Explicitly create the space addressed by this connection before memory use. Existing space: `created: false`. [Guide](../../brain-workspace/references/guide.md#create_space).
- **`delete_space`** — Irreversibly erase the exact space addressed by this connection and all its data. Requires forget permission. Legal hold blocks deletion. `confirm_space_id` — Exact `space_id` from `whoami`. A missing or mismatched ID refuses deletion. [Guide](../../brain-workspace/references/guide.md#delete_space).
- **`subscribe_events`** — Drain a bounded batch of space changes, including lifecycle transitions and lagged ranges. Resume with unchanged `final_cursor` as `from_cursor`. [Guide](../../brain-workspace/references/guide.md#subscribe_events).

## Query diagnostics — `brain-workspace`

- **`explain_query`** — Estimate the cost of passage retrieval in one existing space. Plans with automatic retriever selection. Omit kinds, predicates, time_range, as_of_record_time_unix_nanos, confidence_min and fusion. Keep include_tombstoned and include_superseded off. [Guide](../../brain-workspace/references/guide.md#explain_query).
- **`trace_query`** — Get measured query stage costs. Brain requires a space and refuses query tracing on an exact space. Plan with `explain_query` or use `recall` with `include_trace`. [Guide](../../brain-workspace/references/guide.md#trace_query).
