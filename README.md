# brain-kit

One command to give the agents on your machine a memory they keep between
sessions.

```bash
npx @brain-db/cli
```

It opens your browser, asks you to confirm a code shown in your terminal, and
configures every MCP client it finds — pointing each at **Brain's hosted MCP
server**, installing the Claude Code plugin, and dropping in the skills that
tell an agent *when* memory is worth writing. No key is copied by hand, and
nothing is written until a real credential is in hand.

Your machine runs no MCP server. A client holds a URL and your key and dials
the hosted endpoint, so there is nothing to install, nothing to keep up to
date, and a fix reaches you without a reinstall.

```
  brain connect
  Give the agents on this machine a memory they keep between sessions.

  backend    https://api.stg.arc-labs.ai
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
  server     https://mcp.stg.arc-labs.ai/mcp — remote, over Streamable HTTP

  configured
    ✓ Claude Code       plugin brain installed, key in your keychain
    ✓ Codex CLI         via `codex mcp add --url` — reads the key from $BRAIN_API_KEY
    ✓ Cursor            added ~/.cursor/mcp.json — remote over HTTP
    ✓ VS Code           added …/Code/User/mcp.json — remote over HTTP
    – Claude Desktop    cannot be configured for http from a config file —
                        add it in Settings → Connectors → Add custom connector
    ✓ Gemini CLI        added ~/.gemini/settings.json — remote over HTTP
    ✓ Copilot CLI       added ~/.copilot/mcp-config.json — remote over HTTP
    ✓ skill: brain-memory  ~/.agents/skills/brain-memory
    ✓ skill: brain-memory  ~/.copilot/skills/brain-memory
    ! Claude Desktop    has the tools and no skill — add them in Settings →
                        Capabilities, which takes a .zip of each skill directory

  next
    Pick up the new server:
      Claude Code — restart Claude Code
      Codex CLI — start a new Codex session
      Cursor — restart Cursor
      VS Code — run `MCP: List Servers` and choose Restart on the brain server
      Gemini CLI — start a new Gemini CLI session
      Copilot CLI — start a new Copilot CLI session

    Codex CLI stores only the NAME of the variable to read the key from — its
    own CLI takes no literal token — so until this is exported it is
    configured and cannot authenticate:
      export BRAIN_API_KEY=brain_live_…
      Put that in your shell profile, then open a new shell.

    Then ask your agent:
      "remember that I prefer pnpm over npm"
      "what do you remember about my tooling?"
```

## How a client reaches Brain

Brain hosts the MCP server. The normal install writes a **remote** server into
each client — an endpoint and your key as a bearer — and starts no local
process:

| | |
|---|---|
| **`@brain-db/cli`** (this repo) | Sets a machine up. One-shot, interactive, opens a browser. |
| **Brain's hosted MCP server** | What your clients actually talk to, over Streamable HTTP. Nothing to install. |
| **`@brain-db/mcp`** | The same server as a package, for **self-hosting**. Used only when your deployment runs no MCP server of its own, or when you pass `--self-host`. |

The endpoint is **handed out by the backend that issues your key**, not
compiled in here. A CLI cannot derive it from the API base — they are different
hosts — and a guessed one would point your editors at somebody else's
deployment while reporting success.

### The clients are not interchangeable

Each client's config format decides what can be written, and the differences
are invisible until something quietly fails:

| Client | How it is configured |
|---|---|
| Claude Code | The **plugin**, which carries the server *and* the skills. The key goes in your OS keychain. |
| Codex CLI | `codex mcp add --url`. It stores only the **name** of an env var to read the token from, never the token — so you must export `BRAIN_API_KEY`. |
| Cursor, Windsurf, Warp | `{ "url": …, "headers": { "Authorization": … } }` under `mcpServers`, written `0600`. |
| Zed | The same shape, under **`context_servers`**. Its `settings.json` is JSONC and ships with a comment header, so it is edited as text, not reserialised. |
| Cline | `{ "type": "streamableHttp", "url": …, "headers": … }`. Omit `type` and Cline picks its **legacy SSE** transport, which Brain does not speak. |
| VS Code | `{ "type": "http", "url": …, "headers": … }` under **`servers`** — the one client here that does not read `mcpServers`. |
| Gemini CLI | `{ "httpUrl": …, "headers": … }`. Its `url` is the **SSE** endpoint, so the endpoint belongs in `httpUrl` and nowhere else. |
| Copilot CLI | `{ "type": "http", "url": …, "headers": …, "tools": ["*"] }`. `tools` names which tools are enabled; `*` is all of them. |
| Claude Desktop | **Not automatic.** Its config file takes stdio servers only, and a `url` entry there has been reported to make it rewrite the file and drop every other server on restart. The installer skips it and prints the Connectors step instead. |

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
    ✓ handshake          brain-mcp 0.3.2 answered with 49 tools — https://mcp.stg.arc-labs.ai/mcp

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

  removed
    ✓ Claude Code            plugin brain@arc-labs removed
    ✓ Codex CLI              via `codex mcp remove`
    ! Cursor                 the "brain" server in ~/.cursor/mcp.json is not one of ours — left alone
    ✓ skill: brain-memory    removed ~/.agents/skills/brain-memory

  next
    Restart Claude Code and Codex CLI.

    Your API key still works — removing it from this machine does not retire it.
      Revoke it in the dashboard if this machine should no longer have access.
```

**It removes only what it can show it wrote.** Each config belongs to you and
holds your other servers, so every removal is gated on evidence: a Brain key on
the server entry, our marker file beside the skill, our own repository on the
marketplace. Anything unproven is reported and left where it is — a
`disconnect` that deletes somebody's unrelated `brain` server is worse than one
that leaves ours behind, because the second is visible and the first is not.

Two things it deliberately does not do:

- **It does not revoke the key.** The key keeps working after the last local
  trace of it is gone, and only the dashboard can retire it. So that is the
  closing instruction rather than a silent API call from a cleanup command —
  somebody who runs `disconnect` to cut this machine's access should not walk
  away believing they have.
- **It does not delete the `.brain-backup` copies.** Those are your own config
  from before Brain touched it, and deleting them is the one step here that
  cannot be undone. They are named instead.

Add `--dry-run` to see the list without changing anything, `--client <id>` to
clean up one client, or `--keep-skills` to take the servers out and leave the
shared skills for whatever else reads them.

## Options

| Flag | Meaning |
|---|---|
| `--backend <url>` | A different Brain, e.g. `http://localhost:8080` for a local brain-edge |
| `--mcp-url <url>` | The MCP endpoint to point clients at. Unset means "whatever the deployment that issued the key hands out", which is the answer that cannot be wrong |
| `--client <id>` | Only this client: `claude-code`, `codex`, `cursor`, `vscode`, `claude-desktop`, `windsurf`, `zed`, `cline`, `gemini-cli`, `copilot-cli`, `warp`. Repeatable, and it configures the client whether or not it was detected |
| `--key <key>` | Skip the browser and use this key. For CI and headless machines — it asks the backend whose key it is, so a revoked one fails before anything on the machine is touched |
| `--namespace <name>` | Label the install with this namespace instead of asking. For a machine that cannot reach the backend at all |
| `--machine <name>` | What to call this machine on the approval screen |
| `--no-browser` | Print the URL instead of opening one |
| `--keep-skills` | `disconnect` only: leave `~/.agents/skills` alone |
| `--dry-run` | Say what would change, write nothing |

## The skills

An MCP server is tools. A tool surface with no skill beside it is one an agent
picks wrongly from — **49 tool definitions load on every turn**, and without
guidance the agent reaches for `memory_list` when it meant `recall`, or never
discovers the 41 tools that are not `remember`.

So the skills are the other half of the product, and they are organised by the
**work** rather than by the server's file layout:

| skill | the work | tools |
|---|---|---|
| `brain-memory` | the core loop — store, recall, correct, reason over what is held. The entry point, and it carries a map of everything else | 8 |
| `brain-entities` | people, services, repositories as typed objects with relationships. "Who is X", "how are X and Y connected", merging duplicates | 14 |
| `brain-knowledge` | a claim is wrong, outdated or disputed. Provenance, supersession, retraction | 11 |
| `brain-schema` | declaring the types a workspace uses, and what reads new writes | 6 |
| `brain-workspace` | which workspace this is, why a recall came back empty, what a query cost | 10 |

Only the name and description of each are loaded at startup — about **985
tokens**, the price of the agent knowing the whole surface exists. A skill's
body is paid only when that work comes up, and
`skills/brain-memory/references/tool-index.md` — a one-line entry for all 49 —
only when the agent needs to know whether a capability exists at all.

That index is **generated** from the server's own `registerTool` calls by
`scripts/build-tool-index.py`. A tool renamed in the server and not in the
index is worse than no index: it sends the agent looking for something gone.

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
| Claude Code | the **plugin** — carries the server, the skill, and the key in your OS keychain | bundled with the plugin | `claude plugin uninstall brain@arc-labs`, then the `arc-labs` marketplace once nothing else is installed from it |
| Codex CLI | `codex mcp add` (it owns its TOML) | `~/.agents/skills` | `codex mcp remove brain` |
| Cursor | `~/.cursor/mcp.json` | `~/.agents/skills` | the `brain` entry, if its bearer is a Brain key |
| VS Code | `…/Code/User/mcp.json`, under `servers` | `~/.copilot/skills` | the `brain` entry, if its bearer is a Brain key |
| Claude Desktop | `…/claude_desktop_config.json` | **none on this machine** — Settings → Capabilities takes a `.zip` | the `brain` entry, if it runs `@brain-db/mcp` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `~/.agents/skills` | the `brain` entry, if its bearer is a Brain key |
| Zed | `~/.config/zed/settings.json` (`%APPDATA%\Zed\` on Windows), under `context_servers` | `~/.agents/skills` | the `brain` entry, if its bearer is a Brain key |
| Cline | `~/.cline/data/settings/cline_mcp_settings.json` (`$CLINE_MCP_SETTINGS_PATH`, `$CLINE_DATA_DIR` and `$CLINE_DIR` move it) | `~/.agents/skills`, once Settings → Features → Enable Skills is on | the `brain` entry, if its bearer is a Brain key |
| Gemini CLI | `~/.gemini/settings.json`, endpoint under `httpUrl` | `~/.agents/skills` | the `brain` entry, if its bearer is a Brain key |
| Copilot CLI | `~/.copilot/mcp-config.json` (`$COPILOT_HOME` moves it) | `~/.copilot/skills` | the `brain` entry, if its bearer is a Brain key |
| Warp | `~/.warp/.mcp.json` | `~/.agents/skills` | the `brain` entry, if its bearer is a Brain key |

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
uploaded to the app as a `.zip`. `connect` and `doctor` both say so rather than
reporting a clean success, because a client with the tools and no skill has the
whole surface and no idea which tool answers the question.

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
