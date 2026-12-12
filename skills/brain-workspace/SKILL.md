---
name: brain-workspace
description: Brain workspace diagnostics: the wrong or missing space, an unexpectedly empty recall, sessions, LLM provider keys, capabilities and query traces. Not needed for a plain remember or recall.
---

# Brain workspace

When the memory tools are connected but not behaving:

1. `whoami` — the namespace and space this connection uses. First stop for an
   unexpectedly empty recall.
2. `space not found` — call `create_space` once (idempotent), then retry.
3. `capabilities` and `llm_credential_status` — what this deployment supports,
   and whether extraction has a provider key.

Sessions, what a space refuses, derivation timing and query traces are in
[references/guide.md](references/guide.md).
