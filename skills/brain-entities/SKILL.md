---
name: brain-entities
description: Brain's typed entity graph: finding, creating and relating people, systems and accounts as typed objects, duplicate names and aliases, and walking relationships. Not needed for a plain remember or recall.
---

# Brain entities

Entities are the typed objects memories are about, with canonical names,
aliases and relations. `remember` already extracts them from prose; build the
graph by hand only when asked.

- **Find before you create**: `resolve_entity` (exact name or alias), then
  `list_entities` for the type, and only then `create_entity` with every known
  short form in `aliases`. A duplicate is permanent on a space.
- Read the graph with `get_entity`, `entity_relations`, `traverse_entity` and `recall` with
  `include_graph: true`.

The full procedure, what a space refuses and relation rules are in
[references/guide.md](references/guide.md).
