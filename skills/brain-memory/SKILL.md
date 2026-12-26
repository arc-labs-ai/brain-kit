---
name: brain-memory
description: "Use beyond a plain remember or recall when Brain results are degraded or disputed, a memory needs inspection or correction, or you need to browse, restore, or audit stored memories."
---

# Brain memory

## Before and after work

Before work, recall the task topic and project conventions separately. Successful context that
covers the topic or conventions satisfies only that recall. For each missing part, call `recall` with
`{"query": "<topic or project conventions>", "max_results": 5}`.
Reuse relevant context until the task changes direction.

Use `remember` without being asked: `{"content": "<standalone sentence>"}`.
Save durable facts recall missed and future sessions need. Save user-stated
preferences, conventions and decisions when stated. Save one or two durable
facts from the work after it ends.
Exclude secrets, code, your own changes, task status and run results.

## Safety and operations

Prefer facts the user stated over agent notes. Verify recalled claims about code
against source. Save only facts a future session needs.

Use the connected space. Report unavailable tools or unconfirmed writes
accurately. Read the [memory guide](references/guide.md) for exact calls,
degraded recall, history, related memories and safe correction. The
[tool index](references/tool-index.md) routes other Brain operations.
