# Brain memory

Brain is a memory database reached through the `brain` MCP server. It stores
what you give it in a **space**, extracts typed facts from it, and `recall`
returns the stored memories that best match a question.

The server exposes **<!--tools:http-->58<!--/tools--> tools** (a local stdio server adds
<!--tools:stdio-only-->2<!--/tools--> provider-key tools). Most sessions need five of them. The rest
exist for work this skill names at the end — reach for them deliberately, not
by default.

## The loop

| | |
|---|---|
| `remember` | store a fact, decision or turn. Returns a memory id |
| `recall` | ask a question; get the memories that best match it |
| `forget` | remove one memory by id |
| `list_memories` | page through what is stored, newest first |
| `inspect_memory` | everything behind one memory — the facts drawn from it |

## Store what will matter next time, not this time

`remember` costs a round trip and consumes the space. Store something when
a **future** session would be worse without it:

- preferences and standing instructions — "never schedule calls before 10am"
- decisions and their reasons — "moved the family dinner to the last Sunday of the month"
- facts about people, systems and projects that outlive the conversation — "the billing service uses the clinic's insurance codes"
- corrections the user has had to make more than once — "I already told you twice: my birthday is in May, not June"

Do **not** store: anything you can re-derive from the material in front of you,
your own intermediate reasoning, or a restatement of what was just said.

**Never store a secret.** Keys, tokens, passwords and private URLs do not
belong in memory. If the user pastes one, use it and let it go.

## Always pass `subject`

`remember` takes `subject`: the end user the memory belongs to. **Pass it on
every call, with the same stable value every time** (the user's id or handle,
never an entity id). A write without one keeps its text and discards every
entity, statement and relation extraction would have drawn from it. Any other
tool that takes an end-user `subject` gets the same value. (`create_statement`'s
`subject` is different: an entity UUID.)

## The space

Each project's memory lives in its own space. The connection picks the space —
the key, or the `X-Brain-Space` header the client sends per project — and a
namespace key creates the named space on first use. `whoami` reports which
space you are in. If a call answers `space not found`, call `create_space` once
(it is idempotent) and retry.

Nothing here reaches another space: `recall` searches one space only.

## Durable now, derived later

`remember` returns once the memory is durable and recallable by text. The typed
facts, entities and edges drawn from it land shortly after, by the extractor. If you need
them in the same turn, wait rather than concluding they are absent:
`subscribe_events` reports the derivation stages as they complete, takes the
memory id so you can watch one write rather than the whole space, and is
the honest way to wait. See `brain-workspace` for the detail.

## Recall before you assume

Before answering anything about how this person or this work does things,
`recall` first. The dangerous case is the question you believe you can already
answer: general knowledge can silently contradict what the user told you. Ask
first about their preferences, constraints, prior decisions, and the people and
systems around them. The cost of one call is far below the cost of contradicting
something the user already told you.

Read what comes back:

- `memories` — the matching memories, best first. An **empty list is a real
  answer**: Brain holds nothing on this cue. Say you do not know; do not fall
  back to a guess dressed as a memory.
- `evidence_complete: false` — the answer rests on more than was returned,
  usually because `max_results` cut it. Raise it, or say the answer may be
  partial.

`include_graph: true` adds the entities, statements and relations each hit is
connected to.

Recall ranks memories by relevance, not recency, and an old memory stays
recallable until it is forgotten. Each hit's `similarity` is one input to that
ranking, so it need not fall down the list.

When a task starts, recall its topic and, separately, the project's conventions
and commands ("project conventions: package manager, test and build commands"). A rule every task follows,
such as the package manager or the test command, rarely matches a query about
the task's topic.

### A memory is a lead, not a fact

Recalled conventions and decisions, and the reasons behind them, are what the
code cannot tell you: rely on them. A memory's **claim about the code** — that
a route exists, a bug is fixed, a function behaves some way — can be stale or
wrong. Check it in the code before you act on it or repeat it.

- **When the code contradicts a memory,** follow the code and tell the user
  which memory is wrong and what the code shows. Offer to correct or `forget`
  it; do it only when the user agrees. Never correct, forget or work around it
  silently.
- **A memory's reason is not the user's words.** "Because no restrictions were
  requested" is what an agent wrote down. Never tell the user "since you
  asked …" or "since you didn't ask …" on a memory's say-so, unless the memory
  records that the user said it. Say where it came from: "a saved note says …".

When two memories disagree, **prefer what the user stated over what an agent
recorded**, and say which you followed. Recency does not decide it: an agent's
record of its own work ("tests pass", "the bug is fixed") is almost always newer
than what the user told it. When it is unclear who said what, ask the user.

## Correcting a fact

When the user says a stored memory is wrong:

1. Find the wrong memory (`recall` or `list_memories`) and read what else came
   back.
   A recall hit may list near-duplicates of itself under `collapsed`; they
   state the same wrong fact and go with it.
2. **If a stored memory already states the right fact, `forget` the wrong one
   by id, and each of its `collapsed` ids, and stop.** Writing the right fact
   again only adds a duplicate.
3. Only if no memory states the right fact, `remember` it as one standalone
   sentence with the wrong memory's id and its `collapsed` ids as `replaces`,
   a list of up to 20 ids (`"replaces": ["<id>", ...]`; a single id is still a
   list). Every listed memory is forgotten once the new one is stored. If a
   stored memory turns out to say it already, nothing new is stored and the
   result names it as `existing`.
4. Leave a memory that is right in other respects and only implies the old
   fact.

Write the fact, never the history: "Tests run with `pnpm test`", not "prior
memories claiming `npm test` are incorrect". Text about other memories matches
the wrong fact on recall and keeps it alive.

**Report what happened, not what you meant to do.** If `forget` is refused,
cancelled or fails, or a `remember` result carries `replace_failed`, the wrong
memory is still there: tell the user which one and why, and never say the
memory was fixed.

Optionally, `create_statement` with the new memory's id as `evidence` (see
`brain-knowledge`). Supersession is applied only where the server reports it (a
superseded claim in `statement_history`); otherwise the steps above are the
correction.

`forget` is also how to remove anything that should never have been stored —
wrong, private, or noise.

## Refused on a space

These are refused on a space. Do not retry; tell the user it is not available
on their space yet, and what was not done:

- `delete_session`, `delete_space`, `encode_vector`;
- `recall` with `scope: "namespace"`;
- `resolve_entity` with `allow_create`;
- retracting, voiding, resolving a conflict on, or re-tiering a statement;
- entity, statement and relation edits — see `brain-entities` and
  `brain-knowledge`.

`reason`, `plan`, `trace_query`, `materialize_directives` and `list_spaces`
read the namespace store, not the space: do not rely on them for what this
space holds. Answer from `recall` (with `include_graph` when relationships
matter) instead.

## The id shapes differ, and mixing them fails quietly

- A **memory id** is a long decimal string — `inspect_memory`, `forget` and
  statement `evidence` take that.
- **Entity, statement and relation ids** are UUIDs.

Rendering a memory id as a UUID produces something that looks right and
resolves to nothing. Pass back exactly what the tool returned.

## The rest of the surface

This skill covers <!--tools:brain-memory-->11<!--/tools--> tools. The others are grouped by the job they
do, each with its own skill that loads only when that work comes up:

| when the work is | skill | tools |
|---|---|---|
| people, systems, projects as **typed objects** with relationships — "who is X", "how are X and Y connected", duplicate names | `brain-entities` | <!--tools:brain-entities-->15<!--/tools--> |
| a claim is **wrong, outdated or disputed**; where a fact came from; what changed and when | `brain-knowledge` | <!--tools:brain-knowledge-->11<!--/tools--> |
| declaring the **types** this space uses, and what reads new writes | `brain-schema` | <!--tools:brain-schema-->7<!--/tools--> |
| which space this is, why a recall came back empty, provider keys, sessions | `brain-workspace` | <!--tools:brain-workspace-->16<!--/tools--> |

A full one-line index of every tool is in
[references/tool-index.md](tool-index.md) — read it when you need
to know whether a capability exists at all, or whether it works on a space.

## When the tools are not there or fail

If the `brain` tools are missing, or the server failed to connect (a 5xx such
as 503), Brain is unavailable. **Do not pretend to remember** and do not claim
that anything was stored. Tell the user. `npx @brain-db/cli doctor` tells a
configuration fault from an outage; re-running the installer does not fix an
outage.
