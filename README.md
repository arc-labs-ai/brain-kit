# brain-kit

One command to give the agents on your machine a memory they keep between
sessions.

```bash
npx @brain-db/cli --backend https://api.arc-labs.ai
```

Name the Brain to connect to with `--backend <url>`, or `--local` for the
local stack; there is no default. It opens your browser, asks you to confirm
a code shown in your terminal, and configures every MCP client it finds —
setting up its MCP connection, installing the Claude Code plugin, and dropping
in the skills that tell an agent *when* memory is worth writing. No key is copied
by hand, and no app configuration is written until a credential is in hand.

Apps configured for remote HTTP connect directly to Brain's hosted MCP server.
Apps configured for stdio launch the MCP server locally.

```
  brain connect
  Give the agents on this machine a memory they keep between sessions.

  backend    https://api.arc-labs.ai
  machine    your-laptop
  clients    Claude Code, Codex CLI, Cursor, VS Code, Claude Desktop,
             Gemini CLI, Copilot CLI

  approve
    Your browser will ask you to confirm the code below. Approving creates
    an API key in your account and sends it to this machine — nothing is
    created until you do.

  ┌──────────────────────────────────────────┐
  │   Confirm this code in your browser      │
  │                                          │
  │                WXYZ-2345                 │
  │                                          │
  └──────────────────────────────────────────┘

  granted
  namespace  acme / default
  key        brain_live_…  (not shown)
  server     https://mcp.arc-labs.ai/mcp — remote, over Streamable HTTP

  configured
    ✓ Claude Code       plugin brain installed, key in your keychain
    ✓ Codex CLI         updated ~/.codex/config.toml — remote over HTTP
    ✓ Cursor            added ~/.cursor/mcp.json — remote over HTTP
    ✓ VS Code           added …/Code/User/mcp.json — remote over HTTP
    ✓ Claude Desktop    updated claude_desktop_config.json — local stdio
    ✓ Gemini CLI        added ~/.gemini/settings.json — remote over HTTP
    ✓ Copilot CLI       added ~/.copilot/mcp-config.json — remote over HTTP
    ✓ skill: brain-memory  ~/.agents/skills/brain-memory
    ✓ skill: brain-memory  ~/.copilot/skills/brain-memory
    ✓ archive: brain-memory  built ~/.agents/skills-dist/brain-memory.zip
    ! Claude Desktop    needs its skills uploaded by hand: upload each .zip in
                        Settings → Capabilities → Skills → Upload skill,
                        from ~/.agents/skills-dist

  next
    Pick up the new server:
      Claude Code — restart Claude Code
      Codex CLI — start a new Codex session
      Cursor — restart Cursor
      VS Code — run `MCP: List Servers` and choose Restart on the brain server
      Gemini CLI — start a new Gemini CLI session
      Copilot CLI — start a new Copilot CLI session

    Then ask your agent:
      "remember that I prefer pnpm over npm"
      "what do you remember about my tooling?"
```

## How a client reaches Brain

Brain hosts the MCP server for clients configured for remote HTTP. Their
configuration includes the endpoint and your key as a bearer credential.

| | |
|---|---|
| **`@brain-db/cli`** (this repo) | Sets a machine up. One-shot, interactive, opens a browser. |
| **Brain's hosted MCP server** | What your clients actually talk to, over Streamable HTTP. Nothing to install. |
| **`@brain-db/mcp`** | The same server as a package, for **self-hosting**. Runs locally for self-hosted grants, `--self-host`, Claude Desktop and Codex versions that do not support static HTTP headers. |

The endpoint is **handed out by the backend that issues your key**, not
compiled in here. A CLI cannot derive it from the API base — they are different
hosts — and a guessed one would point your editors at somebody else's
deployment while reporting success.

Every request the CLI makes to the gateway sends `X-Brain-Client: brain-cli/<version>`, in the format every Brain client sends: `<client>/<version>[ <host-app>]`, printable ASCII, at most 64 bytes.

### The clients are not interchangeable

Each client's config format decides what can be written, and the differences
are invisible until something quietly fails:

| Client | How it is configured |
|---|---|
| Claude Code | The **plugin**, which carries the server *and* the skills. The key goes in your OS keychain. |
| Codex CLI | Updates the Brain entry in `config.toml` under `CODEX_HOME` (default `~/.codex`) with owner-only permissions. Hosted installs use static HTTP headers on Codex 0.47.0 and later. Older or unrecognized versions use stdio. It also writes a per-tool `approval_mode` (see [Codex approval](#codex-approval)). |
| Cursor, Windsurf, Warp | `{ "url": …, "headers": { "Authorization": … } }` under `mcpServers`, written `0600`. |
| Zed | The same shape, under **`context_servers`**. Its `settings.json` is JSONC and ships with a comment header, so it is edited as text, not reserialised. |
| Cline | `{ "type": "streamableHttp", "url": …, "headers": … }`. Omit `type` and Cline picks its **legacy SSE** transport, which Brain does not speak. |
| VS Code | `{ "type": "http", "url": …, "headers": … }` under **`servers`** — the one client here that does not read `mcpServers`. |
| Gemini CLI | `{ "httpUrl": …, "headers": … }`. Its `url` is the **SSE** endpoint, so the endpoint belongs in `httpUrl` and nowhere else. |
| Copilot CLI | `{ "type": "http", "url": …, "headers": …, "tools": ["*"] }`. `tools` names which tools are enabled; `*` is all of them. |
| Claude Desktop | Runs the local `@brain-db/mcp` package over stdio using the grant's backend and credential. |

A fixed approval writes the selected space to each configured app. For
**One per project folder**, Claude Code's Brain launcher resolves the folder.
Other apps have their fixed selector cleared and connect reports the limitation.

The CLI saves its machine UUID in `~/.brain/cli-config.json`. Browser sessions
send this UUID alongside the display name shown during approval. The display
name is `--machine` when given; otherwise the name you gave the computer (macOS
`ComputerName`), else the hostname without `.local`. A hostname built from a
MAC address (`Unknown_76:45:47:…`, what macOS reports when DHCP supplies no
name) is never used; the fallback is `<user>'s machine`.

### Codex approval

Codex decides per MCP tool whether to ask before calling it
(`mcp_servers.<id>.tools.<tool>.approval_mode`, values `auto`, `prompt`,
`writes`, `approve`: <https://learn.chatgpt.com/docs/config-file/config-reference>).
Its default, `auto`, runs a tool annotated `readOnlyHint` without asking and asks
for any other tool unless it is annotated neither destructive nor open-world
(`requires_mcp_tool_approval` in `codex-rs/core/src/mcp_tool_call.rs` at
`rust-v0.175.0`). Brain's write tools carry no `openWorldHint`, so every write
asked, and `codex exec`, which cannot ask, cancelled it with "interactive approval
is unavailable in exec mode".

connect writes one `[mcp_servers.brain.tools.<tool>]` table per Brain tool that
is not read-only, from the annotations brain-mcp registers and the blast radius
of each destructive tool:

| the tool | `approval_mode` | in `codex exec` |
|---|---|---|
| `readOnlyHint` (`recall`, `whoami`, `list_*` …) | none written; Codex's `auto` runs it | runs |
| a write, not `destructiveHint` (`remember`, `create_entity`, `link` …) | `approve` | runs |
| a destructive tool that removes one record the user can name: `forget`, `delete_statement`, `retract_statement`, `delete_relation`, `unlink` | `approve` | runs |
| every other destructive tool: `delete_space`, `delete_session`, `replace_schema`, `drop_schema_type`, `delete_llm_credential`, `delete_entity`, `merge_entities`, `update_entity` | `prompt` | cancelled; ask in an interactive session |

The rule is blast radius. A user who tells an agent a memory is wrong has asked
for that memory to go, and `remember` with `replaces` already forgets the
memories it lists without asking, so `forget` gets the same mode. An operation
that erases or rewrites a whole scope (a space, a session, the schema, the
provider key) or an entity, which carries every claim and edge about it, always
asks.
A destructive tool brain-mcp adds later asks until it is classified here
(`SINGLE_RECORD_TOOLS` in `src/clients/codex-toml.ts`). Other settings in a
tool's table, such as `output_token_limit`, are kept.

### Dry run

`connect --dry-run` opens **no** approval request. It prints the backend, the
machine name and the clients it found, reads the deployment's public
`GET /v1/connect/config` to learn which MCP endpoint it would point them at,
and lists the files and plugins it would configure. No code is shown, nothing
waits for a browser, no key is created and nothing is written, including the
machine UUID file. With a supplied key (`--key-stdin` or `BRAIN_MCP_API_KEY`)
the dry run still checks the key with `GET /v1/whoami`, which changes nothing.

## The code, and why you are asked for it

The approval link alone is not enough to connect a machine; the browser also
asks for a code that is printed **only** in the terminal that started the
request.

Without it, a link would be sufficient. Someone opens a session on their own
laptop, sends you the link, you are already signed in, you click *Authorize* —
and a key to **your** account arrives on **their** machine. Every screen in
that flow is truthful; you simply have no way to tell that the machine being
connected is not yours. The code does not travel in the link, so a person who
started no CLI has nothing to type.

## Is it actually working?

```bash
npx @brain-db/cli doctor
```

`doctor` does not read config files and tell you they look right. It takes the
endpoint and key out of a real client's config, **completes an MCP handshake
against them, and counts the tools that come back**:

```
  brain doctor
  Reads what is configured, then actually calls it. The two are not the same thing.

  clients
    ✓ Claude Code        plugin brain@arc-labs
    ✓ Codex CLI          `codex mcp list`
    – Cursor             not installed on this machine
    ✓ VS Code            …/Code/User/mcp.json

  skills
    ✓ Codex CLI          brain-memory, … in ~/.agents/skills
    ! VS Code            nothing in ~/.copilot/skills — tools without the
                         knowledge of when to use them

  server
    ✓ handshake          brain-mcp 0.4.3 answered with 55 tools — https://mcp.arc-labs.ai/mcp

  verdict
    Working. Every client on this machine is set up.
```

When it fails it says which half failed, because the remedies are different:

```
    ✗ handshake   the key was rejected (401) — it may have been revoked; run brain connect again
    ✗ handshake   no MCP server at that URL (404) — check the endpoint path
    ✗ handshake   could not reach it: nothing is listening there
```

That is not belt-and-braces. Three real bugs shipped here and **not one was
visible in any configuration file**:

1. Every client was configured to run the server **locally** over stdio, when
   Brain hosts one. Every config was valid, every install reported success —
   and each user paid a cold `npx` (~1.3s) to start whatever build their own
   machine last fetched.
2. The server's entrypoint guard compared `import.meta.url` against
   `` file://${process.argv[1]} ``, which never matches when npm installs the
   bin as a **symlink**. The process started, matched nothing, ran no server,
   and exited **0**. Clients reported a closed connection; every install step
   had reported success.
3. A user-scoped MCP server **shadows a plugin's server of the same name**.
   Installing both left the plugin enabled, its skill loading, its key unused
   in the keychain — and a different server answering.

Reading the configuration would have told you everything was fine in both
cases. Running it is the only thing that finds them.

## Taking it off again

```bash
npx @brain-db/cli disconnect
```

`connect` writes to six places: an MCP server in three JSON configs, an entry
in Codex's TOML, a Claude Code plugin with your key in the OS keychain, and a
directory of skills under `~/.agents/skills`. Nobody finds all six by hand, and
the two least likely to be found are the two that matter — the key, and the
skills, which live in a shared directory that has nothing to do with Brain.

```
  brain disconnect
  Remove Brain from this machine — the servers, the plugin and the skills.

  server     "brain"
  clients    Claude Code, Codex CLI, Cursor

  backend    https://api.arc-labs.ai
    ✓ key                    brain_abc12… (not shown) revoked

  removed
    ✓ Claude Code            plugin brain@arc-labs removed
    ✓ Codex CLI              via `codex mcp remove`
    ! Cursor                 the "brain" server in ~/.cursor/mcp.json is not one of ours — left alone
    ✓ skill: brain-memory    removed ~/.agents/skills/brain-memory

  next
    Restart Claude Code and Codex CLI.

    This machine's API key is revoked; it no longer works anywhere.
```

**It revokes this machine's key first.** The key found in the clients' configs
(or the key from `--key-stdin` or `BRAIN_MCP_API_KEY`) revokes itself through `DELETE /v1/connect/keys/self` on the Brain
named by `--backend`, `--local`, `BRAIN_MCP_BACKEND_URL` or a local server entry;
a remote entry names only the MCP endpoint, so it needs one of the first three.
Keys are read from the JSON clients' bearer header or env, Codex's
`http_headers`, `bearer_token` or `env`, and any environment variable a config
names for the key. Claude Code keeps its key in the OS keychain, which
`disconnect` cannot read: when that is the only key, it refuses until the key is
piped in or `--keep-key` is given, rather than leave a working key behind. Nothing
local is removed until the server has acknowledged it, so a failed revocation
leaves everything in place and the command can simply be run again. A key that
connect did not issue to this machine, such as one from the dashboard, is
refused and must be revoked in the dashboard; `--keep-key` then removes the
local configuration and leaves the key working.

**It removes only what it can show it wrote.** Each config belongs to you and
holds your other servers, so every removal is gated on evidence: a Brain key on
the server entry, our marker file beside the skill, our own repository on the
marketplace. Anything unproven is reported and left where it is — a
`disconnect` that deletes somebody's unrelated `brain` server is worse than one
that leaves ours behind, because the second is visible and the first is not.

It does not delete the `.brain-backup` copies. Those are your own config from
before Brain touched it, and deleting them is the one step here that cannot be
undone. They are named instead.

Add `--dry-run` to see the list without changing anything, `--client <id>` to
clean up one client, or `--keep-skills` to take the servers out and leave the
shared skills for whatever else reads them.

## Options

| Flag | Meaning |
|---|---|
| `--backend <url>` | The Brain to connect to, e.g. `https://api.arc-labs.ai`. `connect` needs this or `--local` (or `BRAIN_MCP_BACKEND_URL`); there is no default |
| `--local` | The local development stack: the same as `--backend http://127.0.0.1:8080` |
| `--mcp-url <url>` | The MCP endpoint to point clients at. Unset means "whatever the deployment that issued the key hands out", which is the answer that cannot be wrong |
| `--client <id>` | Only this client: `claude-code`, `codex`, `cursor`, `vscode`, `claude-desktop`, `windsurf`, `zed`, `cline`, `gemini-cli`, `copilot-cli`, `warp`. Repeatable, and it configures the client whether or not it was detected |
| `--key-stdin` | Skip the browser and use the key piped on stdin (`printf '%s' "$KEY" \| npx @brain-db/cli --key-stdin …`), or set `BRAIN_MCP_API_KEY` instead. For CI and headless machines — it asks the backend whose key it is, so a revoked one fails before anything on the machine is touched. A key is never an argument: argv lands in shell history and `ps` |
| `--namespace <name>` | Label the install with this namespace instead of asking. For a machine that cannot reach the backend at all |
| `--machine <name>` | What to call this machine on the approval screen (default: the computer's name, see above) |
| `--no-browser` | Print the URL instead of opening one |
| `--keep-skills` | `disconnect` only: leave `~/.agents/skills` alone |
| `--keep-key` | `disconnect` only: leave this machine's key working instead of revoking it first |
| `--dry-run` | Say what would change and write nothing. `connect` opens no approval request and waits for nothing |

## The skills

An MCP server is tools. A tool surface with no skill beside it is one an agent
picks wrongly from — **<!--tools:http-->59<!--/tools--> tool definitions load on every turn** from a hosted
server (<!--tools:stdio-->61<!--/tools--> from a local stdio one), and without guidance the agent
reaches for `list_memories` when it meant `recall`, or never discovers the tools
outside the core loop.

So the skills are the other half of the product, and they are organised by the
**work** rather than by the server's file layout:

| skill | the work | tools |
|---|---|---|
| `brain-memory` | beyond a plain remember or recall — correcting or forgetting a fact, reading an empty, partial or conflicting recall, and what is refused on a space; its guide maps everything else | <!--tools:brain-memory-->12<!--/tools--> |
| `brain-entities` | people, services, repositories as typed objects with relationships. "Who is X", "how are X and Y connected", avoiding duplicates | <!--tools:brain-entities-->15<!--/tools--> |
| `brain-knowledge` | a claim is wrong, outdated or disputed. Provenance and corrections | <!--tools:brain-knowledge-->11<!--/tools--> |
| `brain-schema` | declaring the types a workspace uses, and what reads new writes | <!--tools:brain-schema-->7<!--/tools--> |
| `brain-workspace` | which space this is, why a recall came back empty, provider keys, sessions, what a query did | <!--tools:brain-workspace-->16<!--/tools--> |

A plain remember or recall reads no skill: the instruction block (below) and
the tool descriptions carry it. Each description is narrowed to the unusual
work its skill covers, so only the names and descriptions load at startup —
about **290 tokens** for all five. A `SKILL.md` is a short common path of
under 1,600 characters; the detail sits in its `references/guide.md`, read only
when that work comes up, and `skills/brain-memory/references/tool-index.md` — a
one-line entry for every tool — only when the agent needs to know whether a
capability exists at all.

That index, the tool counts in this README and the skills, and
`src/clients/brain-tools.ts` (each tool's annotations, for Codex approval) are
**generated** by `scripts/build-tool-index.mjs` from the tools the installed
`@brain-db/mcp` registers, once as a stdio server and once as an HTTP server.
`npm run build` runs it with `--check` and fails when any of them is stale.
A tool renamed in the server and not in the index is worse than no index: it
sends the agent looking for something gone. Each entry carries the server's
own "Refused on a created space" note, and the generator adds what brain-db
refuses or reads from the namespace store where the server's description is
silent.

### What the skills teach about spaces

Each project's memory lives in its own space. A namespace key names the space
per request with `X-Brain-Space` and creates it on first use; a space key is
bound to one. The skills tell the agent:

- **Always pass `subject`** on `remember`, the same stable value for one
  user. Without it a write keeps its text and no entities, statements or
  relations are built from it.
- **Correct a fact in steps:** `remember` the corrected fact as a standalone
  statement, `forget` the memory stating the wrong one, and optionally
  `create_statement` citing the new memory. Supersession counts only where the
  server reports it.
- **`create_statement` and `create_relation` cite 1–8 evidence memory ids.**
- **Resolve before creating an entity.** Aliases are given only at
  `create_entity`; on a space entities cannot be merged, renamed or updated.
- **What is refused, and what not to rely on.** `delete_session`,
  `delete_space`, `encode_vector`, `recall` `scope: "namespace"`,
  `resolve_entity` `allow_create`, statement retract/void/resolve-conflict/
  retier, and entity, statement and relation edits are refused. The agent does
  not retry; it tells the user. `reason`, `plan`, `trace_query`,
  `materialize_directives` and `list_spaces` read the namespace store, so the
  agent does not rely on them for a space.

## Automatic memory in the other clients

Only Claude Code has hooks. Everywhere else the agent uses Brain when the model
decides to, and a skill loads only when its description matches the task. So
connect also writes one short block, about 350 tokens, into the user-level
instructions file of each configured client that reads one. The block is
resent with every model call of a session, which is why it stays that small.
It asks the agent to:

- recall twice when a task starts, in one turn and with at most 5 results each:
  once on the task's topic and once on "project conventions: package manager, test and build commands", so
  a rule such as the package manager reaches a task whatever its topic; and
  again only when the task changes direction;
- use recalled conventions and decisions in place of re-reading code, but
  treat a recalled claim about the code as a lead and check it before acting
  on it; when the code disagrees, tell the user and offer to fix or forget the
  memory;
- never present a memory's reason as the user's words unless the memory says
  the user said it;
- when memories disagree, prefer what the user said over what an agent
  recorded, however much newer the agent's record is, and ask when unclear;
- tell the user when any Brain call fails or is refused, and never claim
  success;
- save at most one or two facts that stay true for the next fresh session
  (conventions, where things live, decisions with their reasons) and only ones
  recall did not return; never its own change, a task status or a run's result
  ("tests passed"), which the code and git record;
- when a memory is wrong, `forget` it and the near-duplicate ids recall lists
  under `collapsed`; only when no memory already states the right fact,
  `remember` it with those ids as `"replaces": ["<id>", ...]` instead; never
  write text about earlier memories being wrong.

It also says the connection picks the space and that the skills are for
unusual work only, so a plain recall or remember needs no skill file.

| Client | File | |
|---|---|---|
| Codex CLI | `$CODEX_HOME/AGENTS.md`, or `AGENTS.override.md` when that exists (Codex reads it in place of `AGENTS.md`) | |
| Gemini CLI | `~/.gemini/GEMINI.md` | |
| Copilot CLI | `$COPILOT_HOME/copilot-instructions.md` (`~/.copilot`) | |
| Cursor, Windsurf, VS Code, Zed, Cline, Warp | none written | the skills only |

The block sits between `<!-- brain:start -->` and `<!-- brain:end -->` markers
and is the only text connect writes in those files; `disconnect` removes it, and
the file too when nothing else is left in it.


The Claude Code plugin also ships hooks (`clients/claude-code/hooks/hooks.json`),
so recall and storing happen without the agent deciding to do them. They call
Brain's public HTTP API directly.

### Configuration

| plugin option | meaning |
|---|---|
| `api_key` | The Brain key `brain connect` mints. A **space** key keeps every session's memory in the space `brain_space` names. A **namespace** key with `space:create` and an empty `brain_space` gives each project its own space, created on first use |
| `brain_url` | The one Brain the plugin talks to, e.g. `https://api.arc-labs.ai`, or `http://127.0.0.1:8080` for the local stack (`connect --local` writes that). Required, no default. The hooks call it directly, and the plugin's MCP server is brain-mcp on stdio, started by `hooks/brain/mcp-server.mjs` against the same URL, so tools and hooks cannot reach different Brains |
| `brain_space` | The space the key is bound to. The hooks and the MCP launcher address it in every folder. `brain connect` writes this option. Empty or blank means per-folder routing, which only a namespace key can serve: a space key there is refused, and the session says to set this option |
| `subject` | The user id every write and recall is filed under, so extraction can build entities about you. Empty means a hash of your git `user.email` (else of the OS user). The email itself is never sent |

### Which space

Every request names its space with `X-Brain-Space` and its user with
`X-Brain-Subject`.

**With a space key** (`brain_space` set, as `brain connect` installs it) a
session addresses that one space, for project and personal memory alike, in
every folder, and recall queries it once. A project whose `.brain/project` pins
a different space cannot be served by that key: the session shows
`Brain memory is off: … pins space "x", but the key reaches only space "y"`,
the MCP server refuses to start with the same reason, and nothing is stored.
`/brain-pin` pins the key's space.

**With a namespace key** (`brain_space` empty) a session addresses two spaces:

- **The project space**, from the working directory:
  1. the nearest `.brain/project` file walking up, `{"space":"<slug>"}`. Commit
     it to share the space with a team; a package or a work-tree root can pin
     its own;
  2. in a git repository (the innermost one containing the working directory;
     a linked worktree counts as its main repository; a folder the repository
     ignores does not belong to it): the space recorded for that repository in
     `<plugin data>/projects.json`, else one derived from the `origin` remote
     (`github.com_owner_repo`) or the root commit (`git-<hash>`), then
     recorded, so a later remote rename keeps the space. The first session
     offers once to pin it: `/brain-pin` writes `.brain/project`; nothing is
     ever written into a repository unasked;
  3. any other folder: a random space recorded for its path, created the first
     time something is stored there.
  Home, `/` and the system temp folders have no project space.
- **The personal space**, `me-<hash of the subject>`, for preferences and
  conventions that hold across projects.

Recall queries both spaces in parallel and injects project memories first,
then personal ones, deduplicated, within one budget. Each write goes to exactly
one space.

| event | what happens |
|---|---|
| `SessionStart` | recalls the conventions (tooling, commands, project rules) and the standing facts (decisions, preferences, known traps) from both spaces, in parallel, and injects them, conventions first |
| `UserPromptSubmit` | captures what the prompt asks to remember into its space, while recalling against the prompt from both spaces, and injects the top matches |
| `Stop`, `PreCompact`, `SessionEnd` | queue a detached distiller that reads the new part of the transcript and stores its durable facts, each in the project or the personal space |

`SessionStart` first gives Claude a short guide, the plugin's counterpart of
the block above. It says the notes injected with each prompt are what Brain
holds for it, so Claude relies on them and calls `recall` only when the task
changes direction, with 3–5 results; that recalled conventions and decisions
stand in for reading code, while a note's claim about the code is a lead to
check before acting on it, and a contradiction is told to the user with an
offer to correct or forget the note; that a note's reason is never presented
as something the user said unless the note records it; that what the user said
beats what an agent recorded; that a
failed or refused Brain call is told to the user; and the same correction rule
as the block: forget the wrong memory, and remember a replacement only when no
memory already states the right fact. With
distillation on, the distiller saves what a later session needs; with
`BRAIN_HOOKS_DISTILL=off` the guide carries the same save rules as the block
above. A session whose recall failed gets no guide.

The injected blocks are `Conventions from Brain …`, `Standing memory from
Brain …` or `Relevant memory from Brain …` for the project and `Your
conventions from Brain …` or `Your personal memory from Brain …`, each a list
of memory text with no ids, scores or dates. `SessionStart` recalls the
conventions on their own query, because a rule every task follows rarely
ranks among a task's topical hits, and keeps only memories that read as a
rule, a tool or a command (not a claim about the code); they take at most half
of its 40% share, and the standing facts the rest. `SessionStart` and the first
prompt share one cap of 800 tokens, estimated at four characters per token. A
memory scoring under 0.3 is not injected, and one already in context is not
injected again. A slash command, a prompt under 12 characters and a bare
follow-up such as "yes", "ok" or "go ahead" recall nothing.

What the hooks guarantee:

- **They never break a session.** Each hook exits 0. HTTP work has a 2 s
  deadline (`BRAIN_HOOKS_TIMEOUT_MS`), the process exits 0.8 s after that
  whatever happens, and the hook's own `timeout` is 3 s. Errors go to
  `hooks.log` in the plugin data directory
  (`~/.claude/plugins/data/<plugin id>/`).
- **A down Brain is said once, then skipped.** When Brain is unreachable, the
  key is refused, or no `brain_url` is set, the session shows one
  `Brain memory is off …` notice. Later hooks in that session skip Brain
  without a call: for a minute after an unreachable Brain, ten minutes after a
  refused key. A call cut off by the deadline is a slow Brain, not an outage,
  and is tried again next time.
- **Nothing secret is stored.** API keys, bearer tokens, JWTs, private-key
  blocks, URL credentials and `.env`-style `SECRET=value` assignments are
  replaced with `[REDACTED]` before anything is sent or logged. Text that looks
  like code is not stored.
- **A fact is stored once per session.** Each write carries an
  `Idempotency-Key` derived from the session and the normalised fact.
- **The distiller cannot re-trigger the hooks.** It runs with
  `BRAIN_HOOKS_CHILD=1` and `--settings {"disableAllHooks":true}`, and with no
  tools, MCP servers, CLAUDE.md or auto memory.
- **A missing space is created by the gateway.** A namespace key with
  `space:create` creates the named space on its first use. A space key never
  needs to: its space exists when the key is minted.

| variable | effect |
|---|---|
| `BRAIN_HOOKS=off` | turns every hook off |
| `BRAIN_HOOKS_DEBUG=1` | writes each step to `hooks.log` |
| `BRAIN_HOOKS_DISTILL=off` | keeps recall and explicit remembering, but turns off session distillation |
| `BRAIN_HOOKS_MAX_TOKENS` | the injection cap (default `800`) |
| `BRAIN_HOOKS_TIMEOUT_MS` | the HTTP deadline (default `2000`) |
| `BRAIN_HOOKS_MIN_SCORE` | the lowest recall `similarity_score` that is injected (default `0.3`) |
| `BRAIN_HOOKS_DISTILL_MODEL` | the distiller's model (default `haiku`) |
| `BRAIN_API_KEY`, `BRAIN_URL`, `BRAIN_SUBJECT` | used when the plugin options are not set |
| `BRAIN_MCP_PACKAGE` | the brain-mcp package (or local checkout) the plugin's MCP server runs; default `@brain-db/mcp@^0.4.3` |

The hooks need `node` 20 or later on `PATH`. The code is plain ES modules that
run from the plugin directory as installed, with no `node_modules`. They call
Brain through `@brain-db/sdk`'s `BrainHttpClient`, bundled into one committed
file, `hooks/brain/sdk-http.mjs`, by `npm run hooks:sdk`; `npm run build` fails
while that file differs from the installed SDK. `brain-hook.mjs` is the only
entry point.
The modules under it are grouped by concern: `events/`, `brain/`, `memory/`,
`safety/` and `runtime/`, and each folder's `index.mjs` is its public surface.
They are type-checked by `tsconfig.hooks.json` and tested in `test/hooks/`.

## One copy of each skill

The skills live once, in `skills/`, and reach both delivery paths from there:

```
brain-kit/
├── .claude-plugin/
│   ├── plugin.json        "skills": "./skills/"   ← the Claude Code plugin
│   └── marketplace.json   source: "."
├── skills/                ← THE source of truth
│   ├── brain-memory/{SKILL.md, references/}
│   ├── brain-entities/SKILL.md
│   └── …
└── src/                   the CLI, which copies them to ~/.agents/skills
```

**The repository root is the plugin.** That is what lets one `skills/` serve
both: a plugin's `skills` path must start with `./` and cannot escape the
plugin root, so the alternatives were a second copy under `plugins/brain/` or
a symlink. There was a second copy, and the two were already identical with
nothing keeping them that way — the same drift that has bitten this codebase
in three other places.

Adding another client later means another packaging manifest pointing at the
same `skills/`, never another copy of the skills.

## What gets configured where

| Client | MCP server | Skills | `disconnect` undoes it with |
|---|---|---|---|
| Claude Code | the **plugin** — carries the hooks, the skills, brain-mcp on stdio, and the key in your OS keychain; its one `brain_url` option is the backend this install connected to | bundled with the plugin | `claude plugin uninstall brain@arc-labs`, then the `arc-labs` marketplace once nothing else is installed from it |
| Codex CLI | `$CODEX_HOME/config.toml` or `~/.codex/config.toml` | `~/.agents/skills` | `codex mcp remove brain` |
| Cursor | `~/.cursor/mcp.json` | `~/.agents/skills` | the `brain` entry, if its bearer is a Brain key |
| VS Code | `…/Code/User/mcp.json`, under `servers` | `~/.copilot/skills` | the `brain` entry, if its bearer is a Brain key |
| Claude Desktop | `…/claude_desktop_config.json` | **uploaded by hand** — connect builds one `.zip` per skill in `~/.agents/skills-dist` | the `brain` entry, if it runs `@brain-db/mcp`; the archives |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `~/.agents/skills` | the `brain` entry, if its bearer is a Brain key |
| Zed | `~/.config/zed/settings.json` (`%APPDATA%\Zed\` on Windows), under `context_servers` | `~/.agents/skills` | the `brain` entry, if its bearer is a Brain key |
| Cline | `~/.cline/data/settings/cline_mcp_settings.json` (`$CLINE_MCP_SETTINGS_PATH`, `$CLINE_DATA_DIR` and `$CLINE_DIR` move it) | `~/.agents/skills`, once Settings → Features → Enable Skills is on | the `brain` entry, if its bearer is a Brain key |
| Gemini CLI | `~/.gemini/settings.json`, endpoint under `httpUrl` | `~/.agents/skills` | the `brain` entry, if its bearer is a Brain key |
| Copilot CLI | `~/.copilot/mcp-config.json` (`$COPILOT_HOME` moves it) | `~/.copilot/skills` | the `brain` entry, if its bearer is a Brain key |
| Warp | `~/.warp/.mcp.json` | `~/.agents/skills` | the `brain` entry, if its bearer is a Brain key |

**Every connect brings the plugin up to date.** `claude plugin install` leaves
an installed plugin at the version it has, so connect then runs
`claude plugin marketplace update arc-labs` (a GitHub marketplace is a clone
that offers only what it last fetched) and `claude plugin update brain@arc-labs`.
The plugin's version is the package version — release-please writes both, and
`test/plugin-version.test.ts` fails when they differ — so each release reaches an
existing install as an update. Restart Claude Code to load it. `doctor` compares
the skills of the copy Claude Code actually loads (the marketplace folder for a
directory marketplace, else the installed cache version) with the shipped ones.

**Where the plugin comes from.** `npx @brain-db/cli` installs it from the
GitHub marketplace, `arc-labs-ai/brain-kit`. A brain-kit checkout or a local
build of one (`node dist/bin.js connect …`) installs it from that checkout
instead, as a directory marketplace, so the CLI and the plugin come from the
same tree whatever version it carries. The rule is the checkout's
`.claude-plugin/marketplace.json`, which the published package does not ship.
Switching between the two re-registers the `arc-labs` marketplace, which
uninstalls the plugin and its options for a moment; connect installs and
configures it again in the same run. A marketplace called `arc-labs` that is
neither our repository nor a brain-kit checkout is never touched. When the
installed plugin cannot take the granted space, connect names the missing
`brain_space` option or binding and where it would come from.

Claude Code is the asymmetric one, and deliberately: a user-scoped MCP server
shadows a plugin's server of the same name, so writing one beside the plugin
would break the thing we just installed. If an older install left such a
server behind, this removes it — but only when it matches *our* signature. A
`brain` server somebody else configured is reported, never deleted.

Skills go to the directories the clients found on this machine actually read.
In practice that is two: `~/.agents/skills`, which Codex reads as its USER
scope and Cursor, Windsurf, Zed, Cline, Gemini CLI and Warp each document as a
personal location; and `~/.copilot/skills`, the only personal directory VS Code's
Copilot harness reads, which Copilot CLI reads too. Both get identical bytes —
two copies that disagree would give two clients on one machine different
answers for the same tools, which is what `doctor` checks for. A skill already
there that this tool did not install is left alone.

Claude Desktop reads no skills directory on this machine: its skills are
uploaded to the app as a `.zip` holding the skill's folder at its top level.
`connect` builds one archive per skill in `~/.agents/skills-dist` (an unchanged
skill keeps its archive byte for byte) and names that folder; dragging each
archive into Settings → Capabilities → Skills → Upload skill is the one step
left to you, because the app offers no way to install a skill from outside it.
`doctor` keeps saying so, since a client with the tools and no skill has the
whole surface and no idea which tool answers the question. `disconnect` removes
the archives.

Every JSON file is merged, not replaced: existing servers are preserved, a
backup is written to `<file>.brain-backup` before the first change, the write
is atomic, and a file that cannot be parsed is **refused** rather than
overwritten — a syntax error in your config is not permission to delete the
rest of it.

These files are JSONC, and a merge is a text edit to one property rather than a
rewrite of the document. Your comments, trailing commas, key order,
indentation, line endings and every unrelated setting come out exactly as they
went in, down to a neighbouring server you wrote on a single line. Zed ships
`settings.json` with a comment header and an editor's whole configuration lives
in that one file, so this is the guarantee the writer is built around rather
than a nicety.

## License

Apache-2.0
