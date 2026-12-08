---
name: brain-knowledge
description: Statements and corrections in Brain — the individual subject-predicate-object claims extracted from memories, their provenance, and their history. Use when a stored fact is wrong, outdated or disputed, when the user asks where something came from or what changed and when, when a claim must be removed rather than merely outranked, or when asserting a fact directly instead of waiting for extraction. Triggers on "that's wrong", "correct that", "where did you get that", "what changed", "since when", "retract", audit and provenance questions. Part of the Brain memory database; see brain-memory for the core store and recall loop.
---

# Brain knowledge

A memory is what was said. A **statement** is one claim drawn out of it —
subject, predicate, object. `recall` ranks memories; statements are the audit
view of what those memories claim. This skill is for working at that level:
correcting a claim, and tracing where it came from.

## Reading

| | |
|---|---|
| `list_statements` | page through the facts extracted in this space |
| `get_statement` | one statement, with the memory it came from |
| `statement_history` | the supersession chain, oldest to newest |
| `get_relation` | one typed edge between entities, with its endpoints |

`get_statement` and `get_relation` follow supersession to the current version
by default; pass `follow_supersession: false` to read the exact version you
named.

On a space a chain grows only where the server reports supersession, and
`list_statements`' `only_current` hides only what was superseded. Where nothing
was, an old claim and its correction are both current: compare their evidence
memories and dates rather than trusting `statement_history` or rank.

## Correcting

On a space, every statement and relation edit is refused with
`<OP> is not supported on an exact space`: `supersede_statement`,
`delete_statement`, `retract_statement`, `supersede_relation`,
`delete_relation`, and voiding, resolving a conflict on, or re-tiering a
statement. Do not retry them; tell the user the edit is not available on their
space.

Correct a claim on a space in these steps:

1. `remember` the corrected fact as a standalone statement that says what it
   replaces, with `subject` (see `brain-memory`).
2. `forget` the memory that states the wrong fact (find it with `recall`,
   `list_memories` or the statement's evidence).
3. Optionally, `create_statement` with the new memory's id as `evidence`.

Supersession is applied only where the server reports it; otherwise these
steps are the correction. A wrong edge is corrected the same way: forget the
memory it was drawn from, or that was its evidence, and state the right one.

Where the edits are accepted (not on a space):

- **`supersede_statement`** — the claim changed. Both survive, linked, and
  the new one becomes current.
- **`delete_statement`** — soft tombstone. The row survives for audit and
  stops being returned.
- **`retract_statement`** — marks the content for later zeroing
  (`will_zero_at_unix_nanos`); it stays readable by id until then. Only for
  content that should never have been recorded. A leaked secret must be
  rotated regardless.

## Asserting directly

`create_statement` and `create_relation` write a claim without waiting for
extraction to infer it. Use them when the fact is structural and you already
know it exactly, or when extraction got it wrong.

On a space both need evidence: **1 to 8 active memory ids** that support the
claim. `remember` the fact first (with `subject`), then pass the returned id as
`evidence`. An id that is missing, forgotten or not a memory id is rejected.
`create_relation` accepts no `properties` on a space. `create_statement`'s
`subject` is the subject **entity's UUID** (from `resolve_entity`), not the
end-user subject `remember` takes.

Prefer `remember` for anything a person said in prose. Extraction turns one
sentence into several linked claims; asserting by hand gives you exactly what
you typed and nothing more.
