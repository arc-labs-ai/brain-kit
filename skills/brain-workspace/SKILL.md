---
name: brain-workspace
description: Identity, spaces, sessions, provider keys and query diagnostics for the Brain memory database. Use when a recall comes back empty and the space is in doubt, when the user asks which account, namespace or space is connected, when attributing writes to a session, when checking or installing an LLM provider key, or when a query returns something surprising and the plan would explain it. Triggers on "which workspace", "wrong namespace", "wrong space", "why is this empty", "what did that cost", "why did recall return that", "provider key", "session", "space". Part of the Brain memory database; see brain-memory for the core store and recall loop.
---

# Brain workspace

What to reach for when the memory tools are connected but not behaving — and
the tools for attributing writes and reading what a query did.

## An empty recall is usually the wrong space

Each project's memory lives in its own space inside a **namespace**. The
connection picks the space: a space key is bound to one, and a namespace key
names it per request with the `X-Brain-Space` header the client sends,
creating it on first use. A recall against the wrong space returns empty
`memories`, which reads like "nothing is stored" unless you check.

1. `whoami` — the namespace and space this connection runs as. **First stop
   whenever a recall is unexpectedly empty.**
2. `space not found` — the space was never created. Call `create_space` once
   (idempotent; it reports `created` and the space's stats), then retry.
3. Still empty — check that writes carried a `subject` (see `brain-memory`);
   without one, the entity and graph tools stay empty even when `recall`
   finds the text.

`list_spaces` reads the namespace store's registry, not the spaces created with
`create_space`. Do not use it to diagnose a space.

## What this deployment can do

- `capabilities` — limits, enabled extractor tiers, what this deployment
  supports. Check before assuming a feature exists.
- `llm_credential_status` — whether a provider key is registered, and for
  which provider. Extraction depends on it; without one, writes are refused.
- `verify_llm_credential` — re-checks the registered key with the provider.
  Use when extraction has stopped working and the key is the suspect.
- `test_llm_credential` — checks a key without storing it.
- `put_llm_credential` — registers a key, taking the **name** of an
  environment variable, never the key itself. Registration needs a
  confidential connection; a `501` means the deployment cannot accept it.
- `delete_llm_credential` — removes the key; every later write is refused
  until one is registered again. Confirm with the user first.

## Sessions

A session is recorded on each write and counted in the session's
`memory_count`. It does not separate memories on the read surface:
`list_memories`, `recall`, `graph`, `list_statements` and `inspect_memory`
take no session and answer from the caller's own space only.

| | |
|---|---|
| `create_session` | provision one to attribute writes to |
| `list_sessions` | sessions in this space, newest activity first |
| `delete_session` | refused on a space (`SESSION_DELETE is not supported on an exact space`) |

Create one when you need to count or trace writes for a project or run. A
session is not a way to list or recall that run's memories back. A run with
nothing to separate should omit the session.

Choose a stable identifier from the work at hand — a project, folder or task
name — and derive an integer with SHA-256: read the first 13 hex digits as an
integer. A salted or per-process hash is wrong because it changes across runs.
The id is an integer accepted through 2^53-1 and rejected above it. Reusing it
is idempotent: `create_session` returns `created: false` and keeps the existing
session. Put the human-readable name in `title`; the id carries no name.

`brain-kit` → first 13 hex digits of `SHA-256("brain-kit")`, read as an integer: `2262280137980493`

## Refused on a space

`delete_session`, `delete_space` and `encode_vector` are refused with
`<OP> is not supported on an exact space`, and `recall` with
`scope: "namespace"` is refused (`recall requires exactly one space`). Do not
retry; tell the user what was not done. In particular, a space cannot be
erased from here: say that nothing was deleted.

## Durable now, derived later

`remember` acknowledges after the memory is durable and recallable by text.
The entities, statements and edges are derived shortly after, so a name
resolved immediately can return `not_found` and then resolve. Timing varies
with load and the provider: wait on events, not a fixed delay. Space writes
run the extractor only, so expect few `stage_completed` events per write.

`subscribe_events` reports those stages. Pass the memory id to watch one write
rather than the whole space. When polling, `from_lsn` re-delivers the event it
names rather than resuming after it, so each poll sees one duplicate; the
`sessions` filter does not filter at all, while `memories` works.

## Why a query did that

- `explain_query` — the plan Brain **would** use for this space, and what it
  expects to cost. No execution. Use it when a recall returns something
  surprising.
- `trace_query` — runs a query and reports stage costs, but against the
  namespace store, not the space. Do not rely on it for a space; use
  `recall` with `include_trace: true` to see one recall's pipeline.

## Standing instructions

`materialize_directives` reads the namespace store, not the space, so it does
not see a space's directives. Read them with `list_statements` filtered to the
`directive` kind (see `brain-knowledge`).
