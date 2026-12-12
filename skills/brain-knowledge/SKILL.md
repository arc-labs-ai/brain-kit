---
name: brain-knowledge
description: Brain statements: correcting or retracting an extracted claim, tracing where a fact came from, and what changed when. Not needed for a plain remember or recall.
---

# Brain knowledge

A statement is one subject–predicate–object claim drawn from a memory. Read
them with `list_statements`, `get_statement` and `statement_history`.

On a space every statement and relation edit is refused. Correct a claim by
forgetting the memory that stated the wrong one, and remembering the right fact
only when no memory already states it; do not retry a refused edit.

The reading rules, the correction steps and asserting a statement directly are
in [references/guide.md](references/guide.md).
