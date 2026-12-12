---
name: brain-memory
description: Beyond a plain remember or recall in Brain: correcting or forgetting a stored fact, reading an empty, partial or conflicting recall, memory ids, and what a space refuses. A plain remember or recall needs no skill — call the brain tools directly.
---

# Brain memory

A plain remember or recall needs nothing from this file. Call `recall` with a
short query before answering from this user's or this project's history, and
once more for the project's conventions and commands when a task starts, and
`remember` one self-contained sentence when a later session would need it. A
recalled claim about the code is a lead: check it in the code before acting on
it, and tell the user when the code says otherwise. The
connection picks the space. Never store a secret. If the `brain` tools are
missing or fail, say memory is unavailable; never claim a write or a recall
that did not happen.

Read [references/guide.md](references/guide.md) when you need to:

- **correct** a stored fact — `forget` the wrong memory by id; `remember` the
  right one with `replaces` only when no memory already states it, and tell the
  user if a forget is refused;
- read an **empty, partial** (`evidence_complete: false`), **conflicting or
  stale** recall, or one the code contradicts;
- pass ids back — memory ids are long decimal strings, every other id a UUID;
- know what a **space refuses**, and which skill covers entities, statements,
  schema or the workspace.

[references/tool-index.md](references/tool-index.md) lists every tool in one
line each.
