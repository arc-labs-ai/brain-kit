---
name: brain-schema
description: Brain schema: listing or declaring entity types, predicates and relation types, and fixing an unknown-type rejection from create_entity or create_relation. Not needed for a plain remember or recall.
---

# Brain schema

The workspace declares the entity types, predicates and relation types that
`create_entity` and `create_relation` are checked against.

- Read first: `list_entity_types` (ids for `create_entity`), `get_schema`.
- Add types with `validate_schema`, then `upload_schema`; it merges and cannot
  remove or redefine a type.

Removing a type, history and modelling advice are in
[references/guide.md](references/guide.md).
