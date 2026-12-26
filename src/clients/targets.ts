/**
 * The clients this installer knows how to configure, and what "configure"
 * means for each.
 *
 * The important asymmetry is Claude Code. Every other client gets an MCP
 * server written into a config file. Claude Code gets a **plugin** — and that
 * is not a stylistic preference, it is a correctness fix:
 *
 * 1. A user-scoped MCP server **shadows a plugin's server of the same name.**
 *    Install both and the plugin is enabled, its skill loads, its key sits
 *    unused in the OS keychain, and the server actually answering is the one
 *    with a plaintext key in a config file. Every surface reports success. The
 *    only way to notice is to spot something missing from a list.
 * 2. The plugin carries the **skill**, and 49 MCP tools with no skill is worse
 *    than useless — the agent picks the wrong one. The tools are the
 *    capability; the skill is the knowledge of when to use it.
 * 3. `claude plugin install --config` stores a value marked `sensitive` the
 *    same way the interactive flow does: in the **OS keychain**, not in a file.
 *
 * So for Claude Code the plugin IS the install, and writing a server beside it
 * would break the thing we just set up.
 */

import { homedir, platform } from "node:os";
import { join } from "node:path";
import { codexHome } from "./codex-config.js";
import type { ServerEntry } from "./json.js";

export const NATIVE_CLIENT_ID = {
  CLAUDE_CODE: "claude-code",
  CODEX: "codex",
} as const;

export const DOCTOR_CLIENT_IDS = Object.freeze(Object.values(NATIVE_CLIENT_ID));

/**
 * A **remote** MCP server — the normal case.
 *
 * Brain hosts the MCP server. A client dials it over Streamable HTTP with the
 * user's own key as a bearer and runs no local process at all: nothing to
 * install, nothing to keep up to date, and a server-side fix reaches everyone
 * without a reinstall.
 */
export type RemoteSpec = {
  transport: "http";
  name: string;
  /** The hosted endpoint, as the issuing deployment named it. */
  url: string;
  apiKey: string;
  space?: string;
  /** The API base. Carried for the Claude Code plugin, which stores both. */
  backendUrl: string;
};

/**
 * A **local** MCP server, run as a child process — the self-hosting case.
 *
 * Only reached when the deployment that issued the key hosts no MCP server of
 * its own, or when `--stdio` asks for it. It is the slower path in every
 * respect: a cold `npx` costs ~1.3s against ~0.2s for a resolved binary, the
 * version in use is whatever that machine last fetched, and a fix ships only
 * when every user reinstalls.
 */
export type StdioSpec = {
  transport: "stdio";
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
};

/** What gets written into a client's config. */
export type ServerSpec = RemoteSpec | StdioSpec;

/** How a client reaches an MCP server. */
export type Transport = ServerSpec["transport"];

/** How a client is configured. */
export type Writer =
  /**
   * Merge into a JSON config file's server map.
   *
   * `key` is the map's key in that file and `entry` is that format's spelling
   * of a server. Both are per-client: a map under a key the client does not
   * read, or an endpoint in a field it does not read, is a config that parses
   * and serves nothing.
   */
  | { kind: "json"; path: string; key: string; entry: (spec: ServerSpec) => ServerEntry }
  /** Edit Codex's MCP config and use its CLI for inspection and removal. */
  | { kind: "codex-toml"; bin: string }
  /** Install the Claude Code plugin, which carries the server and the skill. */
  | { kind: "plugin"; bin: string };

/**
 * The spelling most formats read: the endpoint under `url`, a local server
 * under `command`/`args`/`env`, and no transport named in the entry.
 */
function plainEntry(spec: ServerSpec): ServerEntry {
  return spec.transport === "http"
    ? { url: spec.url, headers: remoteHeaders(spec) }
    : { command: spec.command, args: spec.args, env: spec.env };
}

/** VS Code names the transport in the entry: `http` or `stdio`. */
function vscodeEntry(spec: ServerSpec): ServerEntry {
  return spec.transport === "http"
    ? { type: "http", url: spec.url, headers: remoteHeaders(spec) }
    : { type: "stdio", command: spec.command, args: spec.args, env: spec.env };
}

/**
 * Gemini CLI reads a streamable-HTTP endpoint from `httpUrl`.
 *
 * Its `url` is the SSE endpoint, so writing the endpoint there configures a
 * protocol Brain's server does not speak.
 */
function geminiEntry(spec: ServerSpec): ServerEntry {
  return spec.transport === "http"
    ? { httpUrl: spec.url, headers: remoteHeaders(spec) }
    : { command: spec.command, args: spec.args, env: spec.env };
}

/**
 * Cline names a remote transport `streamableHttp` and names none for a local
 * server.
 *
 * The `type` is written and never left out: an entry carrying a `url` with no
 * `type` selects Cline's legacy SSE transport, which Brain's server does not
 * speak, and the omission is a frozen compatibility guarantee rather than an
 * oversight that might be corrected.
 */
function clineEntry(spec: ServerSpec): ServerEntry {
  return spec.transport === "http"
    ? { type: "streamableHttp", url: spec.url, headers: remoteHeaders(spec) }
    : { command: spec.command, args: spec.args, env: spec.env };
}

/**
 * Copilot CLI names the transport `http` or `local`, and enables a server's
 * tools by name.
 *
 * `["*"]` is every tool. The format documents no default for an entry that
 * omits the list, so the list is always written.
 */
function copilotEntry(spec: ServerSpec): ServerEntry {
  const tools = ["*"];
  return spec.transport === "http"
    ? { type: "http", url: spec.url, headers: remoteHeaders(spec), tools }
    : {
        type: "local",
        command: spec.command,
        args: spec.args,
        env: spec.env,
        tools,
      };
}

function remoteHeaders(spec: RemoteSpec): Record<string, string> {
  return {
    Authorization: `Bearer ${spec.apiKey}`,
    ...(spec.space === undefined ? {} : { "X-Brain-Space": spec.space }),
  };
}

/**
 * Where a client finds the skills that make the tool surface usable.
 *
 * A client given the server and no skill has the tools and not the knowledge
 * of when to use them, which is worse than having neither — an agent handed
 * the whole surface picks the wrong tool. So the skill is part of being
 * configured, not an extra, and a client with no way to receive one is
 * reported as such rather than as a clean success.
 *
 * - `directory` — a personal skills directory this client reads. `connect`
 *   installs the bundled skills there.
 * - `plugin` — carried by the Claude Code plugin and versioned with it, so
 *   nothing is installed separately.
 * - `none` — the client has no per-machine skills surface at all. `step` is
 *   what the user has to do themselves.
 */
export type SkillSurface =
  | { kind: "directory"; path: string }
  | { kind: "plugin" }
  /** The app takes skills only as uploaded archives; connect builds them. */
  | { kind: "upload"; step: string };

export type ClientTarget = {
  id: string;
  label: string;
  writer: Writer;
  /** Paths whose existence means this client is installed. */
  evidence: string[];
  /** Where this client reads its skills from, and whether it can at all. */
  skills: SkillSurface;
  /**
   * What makes a written config take effect in this client.
   *
   * A client reads its server list when it starts, so one configured while it
   * is running still knows nothing about Brain. Per-client because some have a
   * lighter action than a full restart, and naming the wrong one sends people
   * looking for a menu they do not have.
   */
  restart: string;
  /**
   * The transports this client's config format can actually express.
   *
   * Per-client and not a global assumption, because the clients genuinely
   * differ and the difference is invisible until something silently fails.
   * Claude Desktop is the one that matters: its config file takes stdio
   * servers only, and a `url` entry there has been reported to make it rewrite
   * the file and drop the whole `mcpServers` section on restart — so writing
   * one is not a harmless no-op, it destroys the user's other servers.
   *
   * A client that cannot express the transport in hand is reported with the
   * manual step for it, never written to and hoped for.
   */
  transports: Transport[];
  /**
   * How to configure a transport this client cannot be written to
   * automatically. Receives the resolved spec so the message can name the real
   * endpoint rather than a placeholder.
   */
  manual?: (spec: ServerSpec) => string;
  docs: string;
};

/**
 * Copilot CLI's home directory.
 *
 * `COPILOT_HOME` moves it, and a machine that sets it keeps no config at the
 * default path at all.
 */
function copilotHome(): string {
  return process.env.COPILOT_HOME ?? join(homedir(), ".copilot");
}

/**
 * Cline's MCP settings file, shared by every Cline surface.
 *
 * One path for the CLI, the VS Code extension and the JetBrains plugin,
 * resolved from the home directory by Cline's own code — so it is the same
 * shape on every platform and does not depend on which editor hosts the
 * extension. Three env vars move it, narrowest first, and a machine that sets
 * one keeps no settings at the default path at all.
 *
 * This is the settings file the CLI and the current extensions read. A Cline
 * extension old enough to still read its editor's own storage directory is not
 * configured by this.
 */
function clineSettingsPath(): string {
  const fromPath = process.env.CLINE_MCP_SETTINGS_PATH;
  if (fromPath) return fromPath;
  const data =
    process.env.CLINE_DATA_DIR ??
    join(process.env.CLINE_DIR ?? join(homedir(), ".cline"), "data");
  return join(data, "settings", "cline_mcp_settings.json");
}

/** Cline's home directory, which holds its settings and its skills. */
function clineHome(): string {
  return process.env.CLINE_DIR ?? join(homedir(), ".cline");
}

/**
 * Zed's config directory, which is **not** the per-user application-support
 * directory on any platform.
 *
 * On macOS Zed keeps settings under `~/.config` and its data under Application
 * Support, so {@link appSupport} finds the wrong one; it also ignores
 * `XDG_CONFIG_HOME` there, honouring it only on Linux. On Windows the directory
 * is `Zed`, capitalised.
 */
function zedConfigDir(): string {
  const home = homedir();
  switch (platform()) {
    case "win32":
      return join(process.env.APPDATA ?? join(home, "AppData", "Roaming"), "Zed");
    case "darwin":
      return join(home, ".config", "zed");
    default:
      return join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "zed");
  }
}

/**
 * The cross-tool skills directory.
 *
 * Codex reads it as its USER scope; Cursor, Windsurf, Zed, Gemini CLI and Warp
 * each document it as a personal location of their own. One authored copy of
 * each skill reaches all of them.
 */
export function agentSkillsDir(): string {
  return join(homedir(), ".agents", "skills");
}

/** Where connect builds the skill archives a client takes only as uploads. */
export function skillArchivesDir(): string {
  return join(homedir(), ".agents", "skills-dist");
}

/**
 * Copilot's personal skills directory.
 *
 * The one location both Copilot surfaces read: VS Code's Copilot harness reads
 * only this one, and Copilot CLI reads it too, so a skill here reaches both.
 */
export function copilotSkillsDir(): string {
  return join(copilotHome(), "skills");
}

/** The distinct skills directories these clients read. */
export function skillDirs(clients: ClientTarget[]): string[] {
  return [
    ...new Set(
      clients.flatMap((c) => (c.skills.kind === "directory" ? [c.skills.path] : [])),
    ),
  ];
}

/** Every skills directory any known client reads, for a removal to sweep. */
export function allSkillDirs(): string[] {
  return skillDirs(targets());
}

/** The per-user application-support directory for this OS. */
export function appSupport(): string {
  const home = homedir();
  switch (platform()) {
    case "darwin":
      return join(home, "Library", "Application Support");
    case "win32":
      return process.env.APPDATA ?? join(home, "AppData", "Roaming");
    default:
      return process.env.XDG_CONFIG_HOME ?? join(home, ".config");
  }
}

/**
 * Every client, in the order they are configured.
 *
 * Claude Code first, because it is the one whose install can fail in an
 * interesting way (a plugin command, an existing marketplace) and seeing that
 * before the easy ones is more useful than after.
 */
export function targets(): ClientTarget[] {
  const home = homedir();
  const support = appSupport();
  return [
    {
      id: NATIVE_CLIENT_ID.CLAUDE_CODE,
      label: "Claude Code",
      // The plugin, NOT `claude mcp add` — see the note at the top of this file.
      writer: { kind: "plugin", bin: "claude" },
      evidence: [join(home, ".claude"), join(home, ".claude.json")],
      // The plugin carries the skills, versioned with it.
      skills: { kind: "plugin" },
      restart: "restart Claude Code",
      // The plugin manifest expresses either, and HTTP is what it ships.
      transports: ["http", "stdio"],
      docs: "https://docs.claude.com/en/docs/claude-code/plugins",
    },
    {
      id: NATIVE_CLIENT_ID.CODEX,
      label: "Codex CLI",
      writer: { kind: "codex-toml", bin: "codex" },
      evidence: [codexHome(home)],
      // Codex discovers user skills under HOME. https://learn.chatgpt.com/docs/build-skills
      skills: { kind: "directory", path: agentSkillsDir() },
      restart: "start a new Codex session",
      transports: ["http", "stdio"],
      docs: "https://developers.openai.com/codex/mcp",
    },
    {
      id: "cursor",
      label: "Cursor",
      writer: {
        kind: "json",
        path: join(home, ".cursor", "mcp.json"),
        key: "mcpServers",
        entry: plainEntry,
      },
      evidence: [join(home, ".cursor")],
      skills: { kind: "directory", path: agentSkillsDir() },
      restart: "restart Cursor",
      transports: ["http", "stdio"],
      docs: "https://cursor.com/docs/context/mcp",
    },
    {
      id: "vscode",
      label: "VS Code",
      // `servers`, NOT `mcpServers`: VS Code is the one client here that reads
      // a different key, and its own docs say so of the Copilot files that use
      // the other one.
      writer: {
        kind: "json",
        path: join(support, "Code", "User", "mcp.json"),
        key: "servers",
        entry: vscodeEntry,
      },
      // The user-profile file sits beside `settings.json` in the user data
      // directory. A named profile keeps its own copy, which this does not
      // write.
      evidence: [join(support, "Code", "User")],
      // Its Copilot harness reads only Copilot's own skills directory; the
      // cross-tool path reaches VS Code's local sessions and not that harness.
      skills: { kind: "directory", path: copilotSkillsDir() },
      restart: "run `MCP: List Servers` and choose Restart on the brain server",
      transports: ["http", "stdio"],
      docs: "https://code.visualstudio.com/docs/agents/reference/mcp-configuration",
    },
    {
      id: "claude-desktop",
      label: "Claude Desktop",
      writer: {
        kind: "json",
        path: join(support, "Claude", "claude_desktop_config.json"),
        key: "mcpServers",
        entry: plainEntry,
      },
      evidence: [join(support, "Claude")],
      // Skills are uploaded to the app as an archive; it reads no directory on
      // this machine. connect builds the archives; the upload is the user's.
      skills: {
        kind: "upload",
        step: "upload each .zip in Settings → Capabilities → Skills → Upload skill",
      },
      restart: "quit Claude Desktop completely and reopen it",
      // stdio ONLY — see `transports` on ClientTarget. A `url` entry in
      // `claude_desktop_config.json` is not merely ignored; it has been
      // reported to take the user's other servers with it on restart.
      transports: ["stdio"],
      manual: (spec) =>
        spec.transport === "http"
          ? `add it in Claude Desktop → Settings → Connectors → Add custom connector, using ${spec.url}`
          : "add it by hand in Settings → Developer → Edit Config",
      docs: "https://modelcontextprotocol.io/quickstart/user",
    },
    {
      id: "windsurf",
      label: "Windsurf",
      writer: {
        kind: "json",
        path: join(home, ".codeium", "windsurf", "mcp_config.json"),
        key: "mcpServers",
        entry: plainEntry,
      },
      evidence: [join(home, ".codeium", "windsurf")],
      skills: { kind: "directory", path: agentSkillsDir() },
      restart: "restart Windsurf",
      transports: ["http", "stdio"],
      docs: "https://docs.windsurf.com/windsurf/cascade/mcp",
    },
    {
      id: "zed",
      label: "Zed",
      // `context_servers`, and a remote server is a bare `url` with `headers`.
      // Its settings file is JSONC and ships with a comment header, which is
      // why the shared writer edits these files as text rather than
      // reserialising them.
      writer: {
        kind: "json",
        path: join(zedConfigDir(), "settings.json"),
        key: "context_servers",
        entry: plainEntry,
      },
      evidence: [zedConfigDir()],
      skills: { kind: "directory", path: agentSkillsDir() },
      // Zed documents no reload action for a settings edit. The MCP Servers
      // page is where a configured server shows up, and its indicator dot is
      // the documented way to see whether this one is running.
      restart:
        "open Settings → AI → MCP Servers and look for a green dot beside brain; restart Zed if it is not there",
      // Its HTTP transport POSTs to the endpoint accepting both JSON and an
      // event stream, and carries `Mcp-Session-Id` — streamable HTTP, which is
      // what Brain's hosted server speaks. A bare `url` with no `Authorization`
      // header starts an OAuth flow instead, so the header is always written.
      transports: ["http", "stdio"],
      docs: "https://zed.dev/docs/ai/mcp",
    },
    {
      id: "cline",
      label: "Cline",
      // `streamableHttp`, not `http` — see {@link clineEntry}.
      writer: {
        kind: "json",
        path: clineSettingsPath(),
        key: "mcpServers",
        entry: clineEntry,
      },
      evidence: [clineHome()],
      // It reads the cross-tool directory as its own global location, and
      // reaches skills there only once Settings → Features → Enable Skills is
      // on.
      skills: { kind: "directory", path: agentSkillsDir() },
      restart: "restart the brain server from Cline's MCP Servers tab",
      transports: ["http", "stdio"],
      docs: "https://docs.cline.bot/mcp/configuring-mcp-servers",
    },
    {
      id: "gemini-cli",
      label: "Gemini CLI",
      // `httpUrl`, not `url` — see {@link geminiEntry}.
      writer: {
        kind: "json",
        path: join(home, ".gemini", "settings.json"),
        key: "mcpServers",
        entry: geminiEntry,
      },
      // The settings file rather than the directory: `~/.gemini` is shared
      // with other Google tools, and its presence does not mean this CLI is
      // installed.
      evidence: [join(home, ".gemini", "settings.json")],
      skills: { kind: "directory", path: agentSkillsDir() },
      restart: "start a new Gemini CLI session",
      transports: ["http", "stdio"],
      docs: "https://google-gemini.github.io/gemini-cli/docs/tools/mcp-server.html",
    },
    {
      id: "copilot-cli",
      label: "Copilot CLI",
      writer: {
        kind: "json",
        path: join(copilotHome(), "mcp-config.json"),
        key: "mcpServers",
        entry: copilotEntry,
      },
      evidence: [copilotHome()],
      skills: { kind: "directory", path: copilotSkillsDir() },
      restart: "start a new Copilot CLI session",
      transports: ["http", "stdio"],
      docs: "https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers",
    },
    {
      id: "warp",
      label: "Warp",
      writer: {
        kind: "json",
        path: join(home, ".warp", ".mcp.json"),
        key: "mcpServers",
        entry: plainEntry,
      },
      evidence: [join(home, ".warp")],
      skills: { kind: "directory", path: agentSkillsDir() },
      restart: "restart Warp",
      transports: ["http", "stdio"],
      docs: "https://docs.warp.dev/agents/capabilities/mcp",
    },
  ];
}

/** The target with this id, if it is one we know. */
export function targetById(id: string): ClientTarget | undefined {
  return targets().find((t) => t.id === id);
}

/** Every known client id, for an error message that names the alternatives. */
export function knownIds(): string[] {
  return targets().map((t) => t.id);
}

/** A refusal with its own remedy, kept apart from how either is laid out. */
export type Refusal = { what: string; remedy: string };

/**
 * Which clients a run should touch, or a refusal naming the mistake.
 *
 * Returns the two halves separately rather than one pre-formatted string. The
 * string version embedded its own indentation, which then collided with the
 * indentation the printer adds — the kind of defect that is invisible in the
 * source and obvious the first time anyone runs it.
 *
 * Shared by every command that takes `--client`, so a typo is answered the
 * same way whether it was passed to `connect` or to `disconnect`.
 */
export function resolveClients(ids: string[]): ClientTarget[] | Refusal {
  if (ids.length === 0) return targets();
  const resolved: ClientTarget[] = [];
  const unknown: string[] = [];
  for (const id of ids) {
    const target = targetById(id);
    if (target) resolved.push(target);
    else unknown.push(id);
  }
  if (unknown.length > 0) {
    return {
      what: `No client called ${unknown.map((u) => `"${u}"`).join(" or ")}.`,
      remedy: `Known clients: ${knownIds().join(", ")}`,
    };
  }
  return resolved;
}
