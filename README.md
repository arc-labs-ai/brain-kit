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

Pick an existing workspace in the browser. If it is missing, create it in the
dashboard first, then run `brain connect` and select it. To switch namespaces
or spaces, reconnect and pick the intended workspace. A supplied key must
resolve to the intended space on the issuing backend.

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
npx @brain-db/cli doctor --client claude-code
npx @brain-db/cli doctor --client codex
```

Run either command on its own, repeat `--client` to check both, or omit it to
check both supported profiles and skip profiles with no Brain install or
ownership record. An explicitly selected missing profile fails, as does a run
with no managed installation to check. Doctor uses the installed settings.

Doctor matches the active MCP route and credential against the ownership
record. Claude Code's proof comes from the active native plugin options.
Doctor checks the shipped skill files for each client and the Brain block in
Codex's effective user instructions. It initializes MCP, lists the tools and
requires `whoami`, `remember`, `recall` and `forget`. Before writing, it calls
`whoami` and checks the approved namespace, immutable space ID and configured
space selector.

In that workspace, doctor writes a temporary memory and checks that recall
returns the exact receipt ID and content. Once it has a write receipt, it
attempts hard forget for that ID even if recall fails. A recall deadline or
unconfirmed cleanup fails the check. Output omits the credential and probe
content. With both clients passing, the status lines are:

```text
✓ Claude Code  Workspace identity, MCP tools, skills, write, recall and cleanup verified
✓ Codex CLI    Workspace identity, MCP tools, skills, write, recall and cleanup verified
```

A failed stage exits nonzero. The failing profile stops before any probe write
if the configuration, credential, skills, instructions, MCP initialization,
tool list or workspace identity check fails. Check the selected profile and
reconnect to the intended workspace if its connection is wrong. For example, a wrong space reports `workspace identity check failed`. If recall
or cleanup fails, the status names that stage. A cleanup failure means erasure of
the temporary memory is unconfirmed.

## Taking it off again

```bash
npx @brain-db/cli disconnect --client claude-code
npx @brain-db/cli disconnect --client codex
```

Omit `--client` to remove all recorded installations, or repeat it to select
several. Add `--dry-run` to preview the changes. Disconnect checks each recorded
installation against what the client currently uses, including active Claude
Code plugin options. A missing ownership record, changed location or changed
MCP entry leaves the installation in place. If Claude's active options cannot
be verified, disconnect reports the failure and preserves the installation.

Disconnect revokes a handoff-issued credential through its recorded issuer
only when the active credential matches the ownership record and no other
client appears to use it. Supplied keys, shared keys, keys whose ownership or
sharing cannot be established, and keys retained with `--keep-key` are
preserved. A failed revocation leaves that installation available for retry.
If the MCP entry changes during revocation, removal stops and the recorded
acknowledgement allows a retry without revoking again.

Disconnect removes matching managed entries and artifacts, retaining shared
artifacts while another managed install owns them. It preserves changed
artifacts and `.brain-backup` copies. `--keep-skills` retains installed skill
directories and archives managed separately from the Claude Code plugin.
Successful server removal reports `plugin brain@arc-labs removed` for Claude
Code and via `codex mcp remove` for Codex CLI. The credential status reports
`Handoff credential revoked.` or `Credential preserved.` when disconnect
evaluates an active credential. Restart the affected clients after removal.

## Options

| Flag | Meaning |
|---|---|
| `--backend <url>` | The Brain to connect to, e.g. `https://api.arc-labs.ai`. `connect` needs this or `--local` (or `BRAIN_MCP_BACKEND_URL`); there is no default |
| `--local` | The local development stack: the same as `--backend http://127.0.0.1:8080` |
| `--mcp-url <url>` | The MCP endpoint to point clients at. Unset means "whatever the deployment that issued the key hands out", which is the answer that cannot be wrong |
| `--client <id>` | Select a client. Repeatable. Doctor supports only `claude-code` and `codex`. Connect and disconnect also accept `cursor`, `vscode`, `claude-desktop`, `windsurf`, `zed`, `cline`, `gemini-cli`, `copilot-cli` and `warp` |
| `--key-stdin` | Skip the browser and use the key piped on stdin (`printf '%s' "$KEY" \| npx @brain-db/cli --key-stdin …`), or set `BRAIN_MCP_API_KEY` instead. For CI and headless machines — it asks the backend whose key it is, so a revoked one fails before anything on the machine is touched. A key is never an argument: argv lands in shell history and `ps` |
| `--namespace <name>` | Connect with a supplied key and require its namespace to match. The issuing backend must be reachable |
| `--machine <name>` | What to call this machine on the approval screen (default: the computer's name, see above) |
| `--no-browser` | Print the URL instead of opening one |
| `--keep-skills` | `disconnect` only: retain separately managed skill directories and archives |
| `--keep-key` | `disconnect` only: preserve even an owned, unshared handoff credential |
| `--dry-run` | Connect or disconnect only. Preview changes without writing them. Connect opens no approval request |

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

Each project's memory lives in its own space. A space key is bound to one
space. A namespace key needs an explicit selector in the MCP configuration
(`X-Brain-Space` for HTTP or `BRAIN_SPACE` for stdio). Run `whoami({})` to
confirm the connected workspace. The skills tell the agent:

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
- **Provision and inspect the connected space.** `create_space({})` ensures the
  configured space exists. `list_spaces` reads the key-visible namespace
  registry, which can omit spaces. Use `whoami` to check the active workspace.
- **Confirm whole-space erasure.** Resolve the exact `space_id` with `whoami`
  and get the user's confirmation of that ID and irreversible erasure before
  calling `delete_space({"confirm_space_id":"<confirmed space_id>"})`. On an
  unconfirmed outcome, check state before considering another call. The server
  can refuse deletion on a created space and leaves its data intact in that
  case. Use `forget` for individual memories.

## Automatic memory in the other clients

Connect writes a Brain block into the user-level instructions of clients
that read one. Its workflow comes from the
[brain-memory skill](skills/brain-memory/SKILL.md#before-and-after-work),
which also supplies the Claude Code session-start guide. Recall the topic
and project conventions before work, using successful context where it
already covers either one. After work, remember one or two durable facts a
future session needs and recall missed, without waiting to be asked.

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

`SessionStart` gives Claude the workflow from the brain-memory skill, including
when a recall attempt fails. Injected context can satisfy either part of pre-work recall
when it covers that part. The guide also carries the skill's unprompted
durable-write rule, including when `BRAIN_HOOKS_DISTILL=off`.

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
| Cursor | `~/.cursor/mcp.json` | `~/.agents/skills` | the matching recorded `brain` entry |
| VS Code | `…/Code/User/mcp.json`, under `servers` | `~/.copilot/skills` | the matching recorded `brain` entry |
| Claude Desktop | `…/claude_desktop_config.json` | **uploaded by hand** — connect builds one `.zip` per skill in `~/.agents/skills-dist` | the matching recorded `brain` entry and owned archives |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `~/.agents/skills` | the matching recorded `brain` entry |
| Zed | `~/.config/zed/settings.json` (`%APPDATA%\Zed\` on Windows), under `context_servers` | `~/.agents/skills` | the matching recorded `brain` entry |
| Cline | `~/.cline/data/settings/cline_mcp_settings.json` (`$CLINE_MCP_SETTINGS_PATH`, `$CLINE_DATA_DIR` and `$CLINE_DIR` move it) | `~/.agents/skills`, once Settings → Features → Enable Skills is on | the matching recorded `brain` entry |
| Gemini CLI | `~/.gemini/settings.json`, endpoint under `httpUrl` | `~/.agents/skills` | the matching recorded `brain` entry |
| Copilot CLI | `~/.copilot/mcp-config.json` (`$COPILOT_HOME` moves it) | `~/.copilot/skills` | the matching recorded `brain` entry |
| Warp | `~/.warp/.mcp.json` | `~/.agents/skills` | the matching recorded `brain` entry |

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

Claude Code uses the plugin's server. A separate user-scoped `brain` server
can shadow it, so resolve a conflicting entry in the client before relying
on the plugin.

Skills go to the directories the clients found on this machine actually read.
In practice that is two: `~/.agents/skills`, which Codex reads as its USER
scope and Cursor, Windsurf, Zed, Cline, Gemini CLI and Warp each document as a
personal location; and `~/.copilot/skills`, the only personal directory VS Code's
Copilot harness reads, which Copilot CLI reads too. Both receive the same shipped skill files. Doctor compares the selected
Codex skill files with the shipped copy. A skill already
there that this tool did not install is left alone.

Claude Desktop reads no skills directory on this machine: its skills are
uploaded to the app as a `.zip` holding the skill's folder at its top level.
`connect` builds one archive per skill in `~/.agents/skills-dist` (an unchanged
skill keeps its archive byte for byte) and names that folder; dragging each
archive into Settings → Capabilities → Skills → Upload skill is the one step
left to you, because the app offers no way to install a skill from outside it.
Disconnect removes matching owned archives. Skills uploaded inside Claude
Desktop are managed in the app.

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
