/**
 * The client registry: where each client's config file is, which key its
 * servers live under, and which spelling of a server entry it reads.
 *
 * All three fail the same way when they are wrong. A config written to a path
 * the client does not read, under a key it does not look for, or with the
 * endpoint in a field it ignores is still valid JSON: the install reports
 * success, the file looks right, and the client has no Brain. That is the
 * failure this installer exists to prevent, so it is the one with tests.
 *
 * `node:os` is stubbed because the paths are the subject. The real `homedir`
 * and `platform` would check one machine's answer and leave the other two
 * platforms' paths asserted nowhere.
 */

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type ClientTarget,
  type ServerSpec,
  type SkillSurface,
  agentSkillsDir,
  allSkillDirs,
  copilotSkillsDir,
  install,
  mergeServer,
  ownsEntry,
  readServer,
  skillDirs,
  targetById,
  targets,
} from "../src/clients/index.js";

const state = vi.hoisted(() => ({
  platform: "darwin" as NodeJS.Platform,
  home: "/home/test",
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => state.home, platform: () => state.platform };
});

const REMOTE: ServerSpec = {
  transport: "http",
  name: "brain",
  url: "https://mcp.example.test/mcp",
  apiKey: "brain_sk_test",
  backendUrl: "https://api.example.test",
};

const LOCAL: ServerSpec = {
  transport: "stdio",
  name: "brain",
  command: "npx",
  args: ["-y", "@brain-db/mcp", "--stdio"],
  env: { BRAIN_MCP_API_KEY: "brain_sk_test" },
};

/** The clients whose config this installer writes itself, and that take HTTP. */
const JSON_CLIENTS = [
  "vscode",
  "zed",
  "cline",
  "gemini-cli",
  "copilot-cli",
  "warp",
] as const;

afterEach(() => {
  state.platform = "darwin";
  state.home = "/home/test";
  vi.unstubAllEnvs();
});

function writerFor(id: string) {
  const target = targetById(id);
  if (!target) throw new Error(`no client called ${id}`);
  if (target.writer.kind !== "json") throw new Error(`${id} is not a JSON client`);
  return target.writer;
}

/** The real client with its config file redirected into a temp directory. */
function redirect(id: string): ClientTarget {
  const target = targetById(id);
  if (!target) throw new Error(`no client called ${id}`);
  const writer = writerFor(id);
  const dir = mkdtempSync(join(tmpdir(), `brain-${id}-`));
  return {
    ...target,
    writer: { ...writer, path: join(dir, basename(writer.path)) },
  };
}

describe("where each config file is, per platform", () => {
  it("puts VS Code's beside its settings in the user data directory", () => {
    state.platform = "darwin";
    expect(writerFor("vscode").path).toBe(
      join("/home/test", "Library", "Application Support", "Code", "User", "mcp.json"),
    );

    state.platform = "linux";
    vi.stubEnv("XDG_CONFIG_HOME", undefined);
    expect(writerFor("vscode").path).toBe(
      join("/home/test", ".config", "Code", "User", "mcp.json"),
    );

    state.platform = "win32";
    vi.stubEnv("APPDATA", "C:/Users/test/AppData/Roaming");
    expect(writerFor("vscode").path).toBe(
      join("C:/Users/test/AppData/Roaming", "Code", "User", "mcp.json"),
    );
  });

  it("puts Gemini CLI's in its home directory on every platform", () => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      state.platform = platform;
      expect(writerFor("gemini-cli").path, platform).toBe(
        join("/home/test", ".gemini", "settings.json"),
      );
    }
  });

  it("puts Warp's in its dot directory on every platform", () => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      state.platform = platform;
      expect(writerFor("warp").path, platform).toBe(
        join("/home/test", ".warp", ".mcp.json"),
      );
    }
  });

  it("puts Copilot CLI's in its home directory on every platform", () => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      state.platform = platform;
      expect(writerFor("copilot-cli").path, platform).toBe(
        join("/home/test", ".copilot", "mcp-config.json"),
      );
    }
  });

  /**
   * Zed keeps settings under `~/.config` on macOS and its data under
   * Application Support, and it honours `XDG_CONFIG_HOME` only on Linux. A
   * path taken from this machine's application-support directory is the wrong
   * file on two of the three platforms.
   */
  it("puts Zed's under .config on macOS and Linux and in APPDATA on Windows", () => {
    state.platform = "darwin";
    vi.stubEnv("XDG_CONFIG_HOME", "/elsewhere/config");
    expect(writerFor("zed").path).toBe(
      join("/home/test", ".config", "zed", "settings.json"),
    );

    state.platform = "linux";
    vi.stubEnv("XDG_CONFIG_HOME", undefined);
    expect(writerFor("zed").path).toBe(
      join("/home/test", ".config", "zed", "settings.json"),
    );

    state.platform = "win32";
    vi.stubEnv("APPDATA", "C:/Users/test/AppData/Roaming");
    expect(writerFor("zed").path).toBe(
      join("C:/Users/test/AppData/Roaming", "Zed", "settings.json"),
    );
  });

  /** On Linux alone, and the directory is lowercase there. */
  it("follows XDG_CONFIG_HOME for Zed on Linux", () => {
    state.platform = "linux";
    vi.stubEnv("XDG_CONFIG_HOME", "/elsewhere/config");
    expect(writerFor("zed").path).toBe(join("/elsewhere/config", "zed", "settings.json"));
  });

  /**
   * One path for every Cline surface — CLI, VS Code extension, JetBrains
   * plugin — resolved from the home directory, so it does not depend on which
   * editor hosts the extension.
   */
  it("puts Cline's in its home directory on every platform", () => {
    for (const platform of ["darwin", "linux", "win32"] as const) {
      state.platform = platform;
      expect(writerFor("cline").path, platform).toBe(
        join("/home/test", ".cline", "data", "settings", "cline_mcp_settings.json"),
      );
    }
  });

  it("follows each of Cline's own overrides, narrowest first", () => {
    vi.stubEnv("CLINE_DIR", "/elsewhere/cline");
    expect(writerFor("cline").path).toBe(
      join("/elsewhere/cline", "data", "settings", "cline_mcp_settings.json"),
    );
    expect(targetById("cline")?.evidence).toContain("/elsewhere/cline");

    vi.stubEnv("CLINE_DATA_DIR", "/elsewhere/data");
    expect(writerFor("cline").path).toBe(
      join("/elsewhere/data", "settings", "cline_mcp_settings.json"),
    );

    vi.stubEnv("CLINE_MCP_SETTINGS_PATH", "/elsewhere/mcp.json");
    expect(writerFor("cline").path).toBe("/elsewhere/mcp.json");
  });

  /** A machine that sets it keeps no config at the default path at all. */
  it("follows COPILOT_HOME when it is set", () => {
    vi.stubEnv("COPILOT_HOME", "/elsewhere/copilot");
    expect(writerFor("copilot-cli").path).toBe(
      join("/elsewhere/copilot", "mcp-config.json"),
    );
    expect(targetById("copilot-cli")?.evidence).toContain("/elsewhere/copilot");
  });

  it("looks for each client where that client's own files are", () => {
    for (const id of JSON_CLIENTS) {
      const target = targetById(id);
      expect(target?.evidence.length, `${id} has no evidence path`).toBeGreaterThan(0);
    }
  });
});

describe("the key each client's servers live under", () => {
  /**
   * Three spellings, and a map written under the wrong one is a file the
   * client loads and ignores.
   */
  it("reads the key each client's own format names", () => {
    const expected: Record<string, string> = {
      vscode: "servers",
      zed: "context_servers",
      cline: "mcpServers",
      "gemini-cli": "mcpServers",
      "copilot-cli": "mcpServers",
      warp: "mcpServers",
      cursor: "mcpServers",
      windsurf: "mcpServers",
      "claude-desktop": "mcpServers",
    };
    for (const [id, key] of Object.entries(expected)) {
      expect(writerFor(id).key, `${id} writes the wrong key`).toBe(key);
    }
  });

  it("writes the server under that key and nowhere else", () => {
    for (const id of JSON_CLIENTS) {
      const target = redirect(id);
      const writer = writerFor(id);
      expect(install(target, REMOTE, false).status, id).toBe("configured");

      const path = target.writer.kind === "json" ? target.writer.path : "";
      const written = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      const map = written[writer.key] as Record<string, unknown>;
      expect(Object.keys(map), id).toEqual(["brain"]);

      for (const wrongKey of ["servers", "mcpServers", "context_servers"]) {
        if (wrongKey === writer.key) continue;
        expect(written[wrongKey], `${id} also wrote ${wrongKey}`).toBeUndefined();
      }
    }
  });
});

describe("the spelling each client reads a remote server in", () => {
  /**
   * Gemini CLI reads streamable HTTP from `httpUrl`. Its `url` is the SSE
   * endpoint, so the endpoint in that field configures a protocol Brain's
   * server does not speak.
   */
  it("gives Gemini CLI httpUrl and never url", () => {
    const entry = writerFor("gemini-cli").entry(REMOTE);
    expect(entry).toEqual({
      httpUrl: "https://mcp.example.test/mcp",
      headers: { Authorization: "Bearer brain_sk_test" },
    });
    expect(entry).not.toHaveProperty("url");
  });

  /** VS Code names the transport in the entry. */
  it("gives VS Code type http with the endpoint under url", () => {
    expect(writerFor("vscode").entry(REMOTE)).toEqual({
      type: "http",
      url: "https://mcp.example.test/mcp",
      headers: { Authorization: "Bearer brain_sk_test" },
    });
  });

  it("gives VS Code type stdio for a local server", () => {
    expect(writerFor("vscode").entry(LOCAL)).toEqual({
      type: "stdio",
      command: "npx",
      args: ["-y", "@brain-db/mcp", "--stdio"],
      env: { BRAIN_MCP_API_KEY: "brain_sk_test" },
    });
  });

  /** Copilot CLI enables a server's tools by name; `*` is all of them. */
  it("gives Copilot CLI type http and every tool", () => {
    expect(writerFor("copilot-cli").entry(REMOTE)).toEqual({
      type: "http",
      url: "https://mcp.example.test/mcp",
      headers: { Authorization: "Bearer brain_sk_test" },
      tools: ["*"],
    });
  });

  /** Its local transport is called `local`, not `stdio`. */
  it("gives Copilot CLI type local for a local server", () => {
    expect(writerFor("copilot-cli").entry(LOCAL)).toEqual({
      type: "local",
      command: "npx",
      args: ["-y", "@brain-db/mcp", "--stdio"],
      env: { BRAIN_MCP_API_KEY: "brain_sk_test" },
      tools: ["*"],
    });
  });

  /**
   * Zed names no transport. Its HTTP transport is streamable HTTP, and a `url`
   * entry carrying no `Authorization` header starts an OAuth flow against the
   * server instead of using the key, so the header is part of the entry.
   */
  it("gives Zed a bare url with the bearer and no transport named", () => {
    const entry = writerFor("zed").entry(REMOTE);
    expect(entry).toEqual({
      url: "https://mcp.example.test/mcp",
      headers: { Authorization: "Bearer brain_sk_test" },
    });
    expect(entry).not.toHaveProperty("type");
    expect(entry).not.toHaveProperty("httpUrl");
  });

  it("gives Zed command, args and env for a local server", () => {
    expect(writerFor("zed").entry(LOCAL)).toEqual({
      command: "npx",
      args: ["-y", "@brain-db/mcp", "--stdio"],
      env: { BRAIN_MCP_API_KEY: "brain_sk_test" },
    });
  });

  /**
   * `streamableHttp`, camelCase, and never omitted: a `url` entry with no
   * `type` selects Cline's legacy SSE transport, which Brain's server does not
   * speak.
   */
  it("gives Cline type streamableHttp", () => {
    expect(writerFor("cline").entry(REMOTE)).toEqual({
      type: "streamableHttp",
      url: "https://mcp.example.test/mcp",
      headers: { Authorization: "Bearer brain_sk_test" },
    });
  });

  /** Cline names no transport for a local server. */
  it("gives Cline no type for a local server", () => {
    const entry = writerFor("cline").entry(LOCAL);
    expect(entry).toEqual({
      command: "npx",
      args: ["-y", "@brain-db/mcp", "--stdio"],
      env: { BRAIN_MCP_API_KEY: "brain_sk_test" },
    });
    expect(entry).not.toHaveProperty("type");
  });

  it("gives Warp a bare url with no transport named", () => {
    const entry = writerFor("warp").entry(REMOTE);
    expect(entry).toEqual({
      url: "https://mcp.example.test/mcp",
      headers: { Authorization: "Bearer brain_sk_test" },
    });
    expect(entry).not.toHaveProperty("type");
  });
});

describe("merging into a config that is already in use", () => {
  it("keeps the other servers and the unrelated settings", () => {
    for (const id of JSON_CLIENTS) {
      const writer = writerFor(id);
      const dir = mkdtempSync(join(tmpdir(), `brain-merge-${id}-`));
      const path = join(dir, basename(writer.path));
      writeFileSync(
        path,
        JSON.stringify({
          [writer.key]: { theirs: { command: "node", args: ["s.js"] } },
          editorPreference: "do not touch",
        }),
      );

      mergeServer({ path, key: writer.key }, "brain", writer.entry(REMOTE));

      const after = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      const map = after[writer.key] as Record<string, unknown>;
      expect(Object.keys(map).sort(), id).toEqual(["brain", "theirs"]);
      expect(after.editorPreference, id).toBe("do not touch");
    }
  });
});

/**
 * Zed ships `settings.json` with a comment header and trailing commas, and
 * that one file holds the user's whole editor configuration. Writing a server
 * into it has to leave every other byte where it was — the alternative is not
 * "Zed is unsupported", it is "this installer destroyed my editor".
 */
describe("writing into the settings file Zed ships", () => {
  /** Verbatim from Zed's own `initial_user_settings.json`. */
  const SHIPPED = `// Zed settings
//
// For information on how to configure Zed, see the Zed
// documentation: https://zed.dev/docs/configuring-zed
//
// To see all of Zed's default settings without changing your
// custom settings, run \`zed: open default settings\` from the
// command palette (cmd-shift-p / ctrl-shift-p)
{
  "ui_font_size": 16,
  "buffer_font_size": 15,
  "theme": {
    "mode": "system",
    "light": "One Light",
    "dark": "One Dark",
  },
}
`;

  /** The block a merge adds, so what is left can be compared to the original. */
  const ADDED = /^ {2}"context_servers": \{[\s\S]*?\n {2}\},\n/m;

  function zed(contents: string): ClientTarget {
    const target = redirect("zed");
    if (target.writer.kind !== "json") throw new Error("unreachable");
    writeFileSync(target.writer.path, contents);
    return target;
  }

  it("changes nothing but the one key it means to change", () => {
    const target = zed(SHIPPED);
    expect(install(target, REMOTE, false).status).toBe("configured");

    const path = target.writer.kind === "json" ? target.writer.path : "";
    const after = readFileSync(path, "utf8");
    expect(after.replace(ADDED, "")).toBe(SHIPPED);
  });

  it("keeps the comment header, the trailing commas and the other settings", () => {
    const target = zed(SHIPPED);
    install(target, REMOTE, false);

    const path = target.writer.kind === "json" ? target.writer.path : "";
    const after = readFileSync(path, "utf8");
    expect(after).toContain("// Zed settings\n");
    expect(after).toContain("// command palette (cmd-shift-p / ctrl-shift-p)\n");
    expect(after).toContain('"dark": "One Dark",\n');
    expect(after).toContain('"ui_font_size": 16,\n');
    if (target.writer.kind !== "json") throw new Error("unreachable");
    expect(readServer(target.writer, "brain")).toEqual(writerFor("zed").entry(REMOTE));
  });

  /**
   * One entry under one name. A second copy is a file whose later entry wins
   * silently while the user reads the first.
   */
  it("replaces a context_servers entry it already has", () => {
    const target = zed(`// Zed settings
{
  "theme": "One Dark",
  "context_servers": {
    // theirs, do not touch
    "theirs": { "command": "node", "args": ["s.js"] },
    "brain": { "url": "https://stale.test/mcp", "headers": {} },
  },
}
`);
    install(target, REMOTE, false);

    if (target.writer.kind !== "json") throw new Error("unreachable");
    const after = readFileSync(target.writer.path, "utf8");
    expect(after.match(/"brain":/g)).toHaveLength(1);
    expect(after).not.toContain("https://stale.test/mcp");
    expect(after).toContain("    // theirs, do not touch\n");
    expect(after).toContain('"theirs": { "command": "node", "args": ["s.js"] },\n');
    expect(readServer(target.writer, "theirs")).toBeTruthy();
  });

  /**
   * A neighbouring server written on one line stays on one line. Laying out
   * the whole map would reflow entries the user never asked to be touched,
   * which is a diff across their settings file for a server they added.
   */
  it("leaves a one-line server beside it exactly as it was", () => {
    const theirs = '    "github": { "url": "https://api.githubcopilot.com/mcp/" },\n';
    const target = zed(`// Zed settings
{
  // my own servers, hands off
  "context_servers": {
${theirs}  },
  "vim_mode": true,
}
`);
    install(target, REMOTE, false);

    if (target.writer.kind !== "json") throw new Error("unreachable");
    const after = readFileSync(target.writer.path, "utf8");
    expect(after).toContain(theirs);
    expect(after).toContain("  // my own servers, hands off\n");
    expect(after).toContain('  "vim_mode": true,\n');
    expect(readServer(target.writer, "github")).toBeTruthy();
  });

  /** A comment is readable input; a syntax error is not. */
  it("refuses a settings file it cannot parse rather than overwriting it", () => {
    const broken = `// Zed settings
{
  "theme": "One Dark",
  "context_servers": {
}
`;
    const target = zed(broken);
    const outcome = install(target, REMOTE, false);

    expect(outcome.status).toBe("failed");
    if (target.writer.kind !== "json") throw new Error("unreachable");
    expect(readFileSync(target.writer.path, "utf8")).toBe(broken);
    expect(existsSync(`${target.writer.path}.brain-backup`)).toBe(false);
  });
});

describe("reading back what was written", () => {
  /**
   * Every client here can express a remote server, which is Brain's normal
   * path, so none of them is skipped for one.
   */
  it("configures each client for a remote server and finds it again", () => {
    for (const id of JSON_CLIENTS) {
      const target = redirect(id);
      expect(target.transports, id).toContain("http");
      expect(install(target, REMOTE, false).status, id).toBe("configured");
      if (target.writer.kind !== "json") throw new Error("unreachable");
      expect(readServer(target.writer, "brain"), id).toBeDefined();
    }
  });

  it("configures each client for a local server and finds it again", () => {
    for (const id of JSON_CLIENTS) {
      const target = redirect(id);
      expect(target.transports, id).toContain("stdio");
      expect(install(target, LOCAL, false).status, id).toBe("configured");
      if (target.writer.kind !== "json") throw new Error("unreachable");
      expect(readServer(target.writer, "brain"), id).toBeDefined();
    }
  });

  /**
   * `disconnect` removes an entry only when it can see it is ours. An entry it
   * cannot recognise is left behind on a machine the user asked to clean.
   */
  it("recognises its own entry as ours in every spelling", () => {
    for (const id of JSON_CLIENTS) {
      expect(ownsEntry(writerFor(id).entry(REMOTE)), id).toBe(true);
      expect(ownsEntry(writerFor(id).entry(LOCAL)), id).toBe(true);
    }
  });

  it("does not claim somebody else's entry in any spelling", () => {
    for (const id of JSON_CLIENTS) {
      const writer = writerFor(id);
      const theirs = {
        ...writer.entry(REMOTE),
        headers: { Authorization: "Bearer sk-someone-else" },
      };
      expect(ownsEntry(theirs), id).toBe(false);
    }
  });
});

describe("the list of clients", () => {
  it("has no two clients writing the same config file", () => {
    const paths = targets()
      .map((t) => (t.writer.kind === "json" ? t.writer.path : undefined))
      .filter((p): p is string => p !== undefined);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("has a unique id for every client", () => {
    const ids = targets().map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("gives every client somewhere to read about its own format", () => {
    for (const target of targets()) {
      expect(target.docs, `${target.id} has no docs link`).toMatch(/^https:\/\//);
    }
  });
});

function surfaceOf(id: string): SkillSurface {
  const target = targetById(id);
  if (!target) throw new Error(`no client called ${id}`);
  return target.skills;
}

function clientsNamed(ids: string[]): ClientTarget[] {
  return ids.map((id) => {
    const target = targetById(id);
    if (!target) throw new Error(`no client called ${id}`);
    return target;
  });
}

/**
 * The skill is half the install.
 *
 * A client given the tools and no skill is in the state this registry's own
 * header calls worse than useless: the agent has the whole surface and no idea
 * which tool answers the question. So every client either receives the skill
 * or says what the user has to do instead.
 */
describe("the skill each client gets alongside the tools", () => {
  it("either delivers the skill or names the step for every client", () => {
    for (const target of targets()) {
      const skills = target.skills;
      if (skills.kind === "directory") {
        expect(skills.path, target.id).toMatch(/skills$/);
      } else if (skills.kind === "none") {
        expect(skills.step, `${target.id} says nothing about its missing skill`).toMatch(
          /\S/,
        );
      }
    }
  });

  /**
   * VS Code's Copilot harness reads only Copilot's own personal directory. The
   * cross-tool path reaches VS Code's local sessions and not that harness, so
   * a skill written only there is one the default harness never loads.
   */
  it("sends both Copilot surfaces to Copilot's own skills directory", () => {
    for (const id of ["vscode", "copilot-cli"]) {
      expect(surfaceOf(id), id).toEqual({
        kind: "directory",
        path: copilotSkillsDir(),
      });
    }
  });

  /**
   * Zed loads skills from `~/.agents/skills` and a trusted worktree's own
   * `.agents/skills`, and from nowhere else; Cline reads the same directory as
   * its global location. Both are the shared path, so neither needs a copy of
   * its own.
   */
  it("sends the cross-tool clients to the shared skills directory", () => {
    for (const id of [
      "codex",
      "cursor",
      "windsurf",
      "zed",
      "cline",
      "gemini-cli",
      "warp",
    ]) {
      expect(surfaceOf(id), id).toEqual({ kind: "directory", path: agentSkillsDir() });
    }
  });

  /** Its skills are uploaded to the app; it reads no directory here. */
  it("says Claude Desktop has no skills directory on this machine", () => {
    const skills = surfaceOf("claude-desktop");
    expect(skills.kind).toBe("none");
    if (skills.kind !== "none") throw new Error("unreachable");
    expect(skills.step).toContain("Settings");
  });

  it("carries the skill with the plugin for Claude Code and installs no copy", () => {
    expect(surfaceOf("claude-code")).toEqual({ kind: "plugin" });
    expect(skillDirs(clientsNamed(["claude-code"]))).toEqual([]);
  });

  it("writes no directory for a machine with nothing that reads one", () => {
    expect(skillDirs(clientsNamed(["claude-desktop", "claude-code"]))).toEqual([]);
  });

  it("writes both directories when both kinds of client are here", () => {
    expect(skillDirs(clientsNamed(["cursor", "vscode"])).sort()).toEqual(
      [agentSkillsDir(), copilotSkillsDir()].sort(),
    );
  });

  it("writes a shared directory once, not once per client", () => {
    expect(skillDirs(clientsNamed(["cursor", "codex", "warp"]))).toEqual([
      agentSkillsDir(),
    ]);
  });

  /**
   * A removal sweeps every directory any client reads, not only the ones the
   * clients still installed read: an uninstalled client left its copy behind,
   * and a cleanup that misses it reports a clean machine.
   */
  it("knows every directory a removal has to sweep", () => {
    expect(allSkillDirs().sort()).toEqual([agentSkillsDir(), copilotSkillsDir()].sort());
  });
});

/**
 * A server list is read when a client starts, so a client configured while it
 * is running still knows nothing about Brain until it is told.
 */
describe("what makes a written config take effect", () => {
  it("names an action for every client", () => {
    for (const target of targets()) {
      expect(target.restart, `${target.id} says nothing`).toMatch(/\S/);
    }
  });

  /** VS Code restarts one server from a command, not the whole window. */
  it("names VS Code's own command rather than a restart it does not need", () => {
    expect(targetById("vscode")?.restart).toContain("MCP: List Servers");
  });

  /** Claude Desktop keeps running in the tray; closing the window is not it. */
  it("tells Claude Desktop users to quit completely", () => {
    expect(targetById("claude-desktop")?.restart).toContain("quit");
  });

  it("tells the session-based CLIs to start a new session", () => {
    for (const id of ["codex", "gemini-cli", "copilot-cli"]) {
      expect(targetById(id)?.restart, id).toContain("new");
    }
  });

  /**
   * Zed documents no reload for a settings edit. Its MCP Servers page is where
   * a configured server shows up, and the indicator dot beside it is the
   * documented way to see whether this one is running.
   */
  it("sends Zed users to the page that shows whether the server is running", () => {
    const restart = targetById("zed")?.restart ?? "";
    expect(restart).toContain("MCP Servers");
    expect(restart).toContain("restart Zed");
  });

  it("sends Cline users to its own MCP Servers tab", () => {
    expect(targetById("cline")?.restart).toContain("MCP Servers");
  });
});
