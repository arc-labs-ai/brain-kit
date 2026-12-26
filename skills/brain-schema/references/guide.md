# Brain schema

Use this guide to inspect or change declarations for entity types, predicates
and relation types, or to diagnose an unknown-type refusal. For numeric
`entity_type_id` values use the entity types listing in `brain-entities`.

Tool inputs are defined in `brain-mcp/src/server/tools/schema.ts:32` and
result fields in `brain-mcp/src/backend/contract-types.ts:2478`.

## Scope and retry

Confirm the connected namespace and space with `whoami`. In a created space
send `scope: "space"` explicitly for validation, upload, replacement and
drop. The MCP write tools advertise a namespace default, which the engine
refuses for callers in a space. On a scope refusal, confirm the intended
target before correcting the argument. Stop if the credential lacks access.
See `brain-edge/src/dto/schema.rs:267` and
`brain-db/crates/brain-server/src/shard/space_operations/schema.rs:49`.

On a schema response, inspect `validation_errors` by severity, code and
source location. Treat errors or a tool refusal as failed changes. Correct
input or resolve a conflict against the current schema before retrying.
After a write times out or its result is uncertain, read the active schema
and history in the same connection. If the intended change is present,
verify it and stop. If another change intervened, recalculate the proposal
and renew any destructive consent. If the outcome is still unclear, stop.

## `get_schema`

Read the active schema with `{}` before declaring or using a typed
predicate or relation. Optional `namespace` defaults to your own and
optional `version` (positive integer) selects a past revision. Read
`schema_document` and `schema_version` together. A 404 on the active
schema can mean no schema has been declared. For a missing historical
version, consult the version history and check the connection before
assuming there is no schema.

## `validate_schema`

Check an additive document using `{schema_document, scope}`. The document
is a nonempty DSL string. Inspect `would_be_version` and
`validation_errors`, fix the reported locations and rerun validation before
uploading. On a created space the engine evaluates an additive merge without
committing it. A clean result gives no preview of replacement or drop
effects. See
`brain-db/crates/brain-server/src/shard/space_operations/schema.rs:366`.

## `upload_schema`

Add declarations by passing `{schema_document, scope, dry_run: true}`
first. Check validation errors, then omit `dry_run` or set it to false to
commit the same document. Read back the active document and confirm its
`schema_version` before using the declarations. Upload merges declarations.
Omitting one leaves it in place and redefining an existing declaration can
conflict. On conflict, reread the active document and revise the additive
proposal. A replacement requires its own review and consent.

The DSL uses the workspace namespace and declared type names.

```text
namespace acme
define entity_type Person { attributes {} }
define entity_type Org { attributes {} }
define predicate works_at { kind: Fact subject: Entity<Person> object: Entity<Org> }
define predicate born { kind: Event subject: Entity<Person> object: Value<timestamp> }
define relation_type reports_into { from: Person to: Org cardinality: many-to-one }
```

Predicate kinds are `Fact`, `Preference`, `Event`, `Attribute`,
`Relation`, `Directive`, and `Any`. Predicate object forms include
`Value<text>`, `Value<number>`, `Value<bool>`, `Value<date>`,
`Value<timestamp>`, `Entity<Name>`, `Memory`, `Statement`, and `Any`.
Relation endpoints take bare type names. Relation declarations also accept
`symmetric:`, `properties { }`, and `description:`.

## `list_schema_versions`

Use history to find a past revision or reconcile an uncertain write. Call
with optional `limit` (integer 1–200) and `cursor` (string). Inspect
`items` for version metadata and use the returned `next_cursor` only if
present. Stop at a missing cursor. For an invalid cursor, restart from the
first page in the same scope. Fetch the document itself by version. See
`brain-edge/src/dto/schema.rs:583` for the page shape.

## `list_extractors`

Inspect the registered extractors when a write's derived claims differ
from what you expected. Call with optional `limit` (integer 1–200) and
lowercase hex `cursor` from `meta.next_cursor`. Read `data` and continue
while a cursor is present, including across an empty page. Restart with
`{}` if the cursor is invalid. Use the result to identify registered
extractors. This read offers no extractor configuration. See
`brain-mcp/src/server/schema.ts:103` and
`brain-mcp/src/backend/index.ts:1368`.

## `drop_schema_type`

Remove one declared predicate or relation type using
`{kind, name, scope, force: false}`. Set `kind` to `predicate` or
`relation_type`. Use the bare name or one prefix matching your namespace.
Entity types are outside this tool's supported kinds. Confirm intent
before calling. The exact-space implementation can commit a drop with
`force: false` and reports `live_rows: 0`; assess dependent data before
calling. See
`brain-db/crates/brain-server/src/shard/space_operations/schema.rs:179` and
`brain-db/crates/brain-server/src/shard/space_operations/schema.rs:249`.
Check `dropped`, `live_rows` and `validation_errors`. If `dropped` is false,
check whether the declaration is already absent or the server refused the
change. Use `force: true` only with explicit consent to its impact on
dependent rows. On a foreign name or unsupported kind, stop or correct the
target. Read back the active schema after a drop.

## `replace_schema`

Use this only when the user intends to replace the full declaration set.
Read the current document, compare it with the complete proposed document,
and review omitted or changed declarations and impact on dependent data
before obtaining explicit consent. Send
`{schema_document, scope, force_drop_existing: true}`. Check
`validation_errors`, `schema_version` and `dropped_count`, then read back
the active document. A false flag is refused before the engine can evaluate
the proposal. Compare documents before calling. See
`brain-edge/src/dto/schema.rs:322` and
`brain-edge/src/app/handlers/schema.rs:151`.
