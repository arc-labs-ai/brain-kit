---
name: brain-entities
description: The typed entity graph in Brain — people, services, repositories, accounts and the relationships between them. Use when the user asks who or what something is, how two things are connected, what depends on what, or when the same thing has been referred to by several names. Triggers on "who is", "what is", "how are X and Y related", "what depends on", "the Acme account", "is that the same person", duplicate or alias questions, and any question answered by walking relationships rather than by reading a memory. Part of the Brain memory database; see brain-memory for the core store and recall loop.
---

# Brain entities

Memories are prose that Brain extracts facts from. **Entities are the objects
those facts are about** — a person, a service, a repository, a customer — with
a canonical name, a type, attributes and typed relations to other entities.

On a space the graph is written by extraction from `remember` and by
`create_entity` / `create_relation`. Extraction builds entities only from
writes that carry a `subject` (see `brain-memory`); without one, every tool
here comes back empty. Do not build a graph by hand for loose prose:
`remember` already extracts what it can.

## Find before you create

On a space an entity cannot be renamed, merged or given a new alias after it is
created, so a duplicate is permanent. Avoid creating one:

1. `resolve_entity` — without `allow_create` (refused on a space). It matches
   exactly, ignoring case and surrounding whitespace, against the canonical
   name or a recorded alias; it is not fuzzy. Try the name and the short forms
   people use.
   - `resolved` — use it. A canonical match beats an alias match within a type.
   - `ambiguous` — the name matches more than one entity; disambiguate
     `candidate_ids` with `type_hint`, or ask. Never treat it as absent.
   - `not_found` — no exact match. It does not prove absence.
2. `list_entities` for the type — check for the same thing under another name.
   `mention_count_min` keeps entities cited by at least that many distinct
   memories.
3. Only then `create_entity`, with **every known short form in `aliases`** —
   aliases can be given only at creation. A name that already exists for that
   type returns the existing entity's id rather than a second entity.

`get_entity` reads one entity by id, with its canonical name, type and
attributes. `list_entities` requires a type; there is no list across all types.

A freshly `remember`ed name can resolve `not_found` until extraction lands;
wait on `subscribe_events` (see `brain-workspace`).

## Reading the graph

| | |
|---|---|
| `entity_relations` | the relations on one entity, without walking further |
| `traverse_entity` | walk outward along relations — "what does this depend on" |
| `graph` | a page of the whole graph, entities and relations |

`traverse_entity` answers reachability questions. Prefer it over pulling
entities back one at a time and joining them yourself. When the answer matters,
narrow by `relation_types` for the edge kind you care about and compare: a
narrower filter can surface paths the broad walk omitted.

## Refused on a space

`update_entity`, `rename_entity`, `merge_entities`, `unmerge_entity` and
`delete_entity` are refused with `<OP> is not supported on an exact space`.
Do not retry; tell the user the edit is not available on their space.
`create_entity` and `create_relation` are refused when the request carries no
subject (`… require a non-nil subject`); report that the same way.

- **Wrong fact about an entity:** correct the fact, not the entity — the
  remember-then-forget steps in `brain-memory`.
- **Duplicates** ("Priya" and "Priya Nair"): they cannot be merged yet. Say
  so, answer from both, and resolve by the name the user used.
- **Wrong name or missing alias:** cannot be changed yet.
- **An entity that should not exist:** `forget` the memories it was drawn
  from.

Where these edits are accepted (not on a space): `update_entity` replaces
name, aliases and attributes **wholesale**; `rename_entity` keeps the old name
as an alias; `merge_entities` is reversible with `unmerge_entity`; and
`delete_entity` destroys aliases for good. Merge only on clear evidence — a
merged graph reads as settled fact to everything downstream.

## Relations

Typed edges between entities live in `brain-knowledge` —
`create_relation`, `get_relation`, and the edits refused on a space.
Edges between **memories** (`caused`, `followed_by`) are `link` and `unlink`
here: a memory edge records sequence or cause between two things that
happened, not a fact about two objects.
