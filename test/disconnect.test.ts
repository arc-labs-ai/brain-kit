import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.js";
import {
  type ClientTarget,
  type ConfigFile,
  SERVER_NAME,
  agentSkillsDir,
  codexKey,
  mergeServer,
  ownsEntry,
  readServer,
  uninstall,
} from "../src/clients/index.js";
import { installSkills, removeSkills } from "../src/clients/skills.js";
import { PACKAGE_VERSION } from "../src/version.js";

const OURS_REMOTE = {
  url: "https://mcp.stg.arc-labs.ai/mcp",
  headers: { Authorization: "Bearer brain_abc123" },
};

const OURS_LOCAL = {
  command: "npx",
  args: ["-y", "@brain-db/mcp", "--stdio"],
  env: { BRAIN_MCP_API_KEY: "brain_abc123" },
};

let dir: string;
let path: string;

/** A JSON-config client pointed at a temp file. */
function target(configPath: string): ClientTarget {
  return {
    id: "test-client",
    label: "Test Client",
    writer: {
      kind: "json",
      path: configPath,
      key: "mcpServers",
      entry: () => OURS_REMOTE,
    },
    evidence: [],
    skills: { kind: "directory", path: agentSkillsDir() },
    restart: "restart it",
    transports: ["http", "stdio"],
    docs: "",
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "brain-disconnect-"));
  path = join(dir, "mcp.json");
});

/** The config file under test, with the key every client here reads. */
function file(configPath: string = path): ConfigFile {
  return { path: configPath, key: "mcpServers" };
}

function read(): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

describe("recognising our own entry", () => {
  it("claims a remote server carrying a Brain key", () => {
    expect(ownsEntry(OURS_REMOTE)).toBe(true);
  });

  it("claims a local server running our package", () => {
    expect(ownsEntry(OURS_LOCAL)).toBe(true);
  });

  /**
   * The self-hosting case. Ownership is the key, not the hostname — anything
   * else would refuse to clean up after the people most likely to need it.
   */
  it("claims a remote server on somebody else's host, if the key is ours", () => {
    expect(
      ownsEntry({
        url: "https://brain.internal.example.com/mcp",
        headers: { Authorization: "Bearer brain_selfhosted" },
      }),
    ).toBe(true);
  });

  it("disclaims a remote server whose bearer is not a Brain key", () => {
    expect(
      ownsEntry({
        url: "https://mcp.example.com/mcp",
        headers: { Authorization: "Bearer sk-not-ours" },
      }),
    ).toBe(false);
  });

  it("disclaims a remote server with no bearer at all", () => {
    expect(ownsEntry({ url: "https://mcp.example.com/mcp", headers: {} })).toBe(false);
  });

  it("disclaims a local server running something else", () => {
    expect(ownsEntry({ command: "node", args: ["their-server.js"], env: {} })).toBe(
      false,
    );
  });
});

describe("removing our server from a config", () => {
  it("takes ours out and leaves everything else untouched", () => {
    writeFileSync(
      path,
      JSON.stringify({
        mcpServers: { theirs: { command: "node", args: ["s.js"] } },
        editorPreference: "do not touch",
      }),
    );
    mergeServer(file(), SERVER_NAME, OURS_REMOTE);

    const removal = uninstall(target(path), false);
    expect(removal.status).toBe("removed");
    expect(readServer(file(), SERVER_NAME)).toBeUndefined();
    expect(readServer(file(), "theirs")).toBeTruthy();
    expect(read().editorPreference).toBe("do not touch");
  });

  /** THE test. A server under our name that we did not write stays put. */
  it("refuses to delete somebody else's server of the same name", () => {
    const theirs = { url: "https://brain.example.com/mcp", headers: {} };
    mergeServer(file(), SERVER_NAME, theirs);

    const removal = uninstall(target(path), false);
    expect(removal.status).toBe("kept");
    expect(removal.detail).toContain("not one of ours");
    expect(readServer(file(), SERVER_NAME)).toEqual(theirs);
  });

  it("reports an absent entry as absent rather than as a failure", () => {
    const removal = uninstall(target(path), false);
    expect(removal.status).toBe("absent");
  });

  it("reports a config file that does not exist as absent", () => {
    const removal = uninstall(target(join(dir, "nowhere", "mcp.json")), false);
    expect(removal.status).toBe("absent");
  });

  it("writes nothing on a dry run", () => {
    mergeServer(file(), SERVER_NAME, OURS_REMOTE);
    const before = readFileSync(path, "utf8");

    const removal = uninstall(target(path), true);
    expect(removal.status).toBe("would");
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(readServer(file(), SERVER_NAME)).toEqual(OURS_REMOTE);
  });

  /**
   * An unparseable config is refused on the way out for the same reason it is
   * refused on the way in: a trailing comma in someone's file is not
   * permission to rewrite it.
   */
  it("leaves an unparseable config alone instead of rewriting it", () => {
    writeFileSync(path, "{{{ not json");
    const removal = uninstall(target(path), false);
    expect(removal.status).toBe("absent");
    expect(readFileSync(path, "utf8")).toBe("{{{ not json");
  });
});

describe("removing the shared skills", () => {
  /**
   * `~/.agents/skills` is shared with every other agent tool on the machine,
   * so these run against a temp HOME. Without that, a test run would delete
   * the developer's own skills — which is precisely the class of mistake the
   * marker file exists to prevent.
   */
  let home: string;
  const realHome = process.env.HOME;
  const realProfile = process.env.USERPROFILE;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "brain-home-"));
    process.env.HOME = home;
    process.env.USERPROFILE = home;
  });

  // Put it back. A worker that outlives this file with HOME pointed at a
  // deleted temp directory is a confusing failure in somebody else's test.
  afterEach(() => {
    process.env.HOME = realHome;
    process.env.USERPROFILE = realProfile;
  });

  it("removes the ones it installed", () => {
    const installed = installSkills(false, [agentSkillsDir()]);
    expect(installed.length).toBeGreaterThan(0);
    expect(installed.every((s) => s.status === "installed")).toBe(true);

    const removed = removeSkills(false, [agentSkillsDir()]);
    expect(removed.length).toBe(installed.length);
    expect(removed.every((s) => s.status === "removed")).toBe(true);
    for (const skill of removed) {
      expect(existsSync(join(agentSkillsDir(), skill.name))).toBe(false);
    }
  });

  it("leaves a skill it did not install, even under one of our names", () => {
    const installed = installSkills(false, [agentSkillsDir()]);
    const name = installed[0]?.name;
    if (name === undefined) throw new Error("no bundled skills to test with");

    // Theirs: same name, no marker file.
    const mine = join(agentSkillsDir(), name);
    removeSkills(false, [agentSkillsDir()]);
    mkdirSync(mine, { recursive: true });
    writeFileSync(join(mine, "SKILL.md"), "---\nname: mine\n---\n");

    expect(removeSkills(false, [agentSkillsDir()])).toEqual([]);
    expect(existsSync(join(mine, "SKILL.md"))).toBe(true);
  });

  it("deletes nothing on a dry run", () => {
    installSkills(false, [agentSkillsDir()]);
    const planned = removeSkills(true, [agentSkillsDir()]);
    expect(planned.length).toBeGreaterThan(0);
    expect(planned.every((s) => s.status === "skipped")).toBe(true);
    for (const skill of planned) {
      expect(existsSync(join(agentSkillsDir(), skill.name))).toBe(true);
    }
  });

  it("reports nothing on a machine with no skills directory", () => {
    expect(removeSkills(false, [agentSkillsDir()])).toEqual([]);
  });
});

describe("managed disconnect through the CLI", () => {
  const backend = "http://127.0.0.1:8080";
  const mcp = "http://127.0.0.1:8765/mcp";
  const key = "brain_disposable_fixture";
  let home: string;
  let cursor: string;
  let codex: string;
  let ownership: string;
  let fetch: ReturnType<typeof fixture>;
  let revokeStatus: number;

  function fixture() {
    return vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = new URL(String(input));
      if (url.origin !== backend) throw new Error("Unexpected fixture origin");
      if (url.pathname === "/v1/connect/keys/self") {
        expect(init?.method).toBe("DELETE");
        expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${key}`);
        return new Response(null, { status: revokeStatus });
      }
      if (url.pathname === "/v1/connect/config") {
        return Response.json({ backend_url: backend, mcp_url: mcp });
      }
      if (url.pathname === "/v1/whoami") {
        return Response.json({ namespace: "fixture", space: "personal" });
      }
      if (url.pathname === "/v1/connect/sessions") {
        return Response.json(
          {
            session_id: "fixture",
            session_secret: "fixture-secret",
            user_code: "WXYZ-2345",
            approve_url: `${backend}/approve`,
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          },
          { status: 201, headers: { Location: "/v1/connect/sessions/fixture" } },
        );
      }
      if (url.pathname === "/v1/connect/sessions/fixture/stream") {
        return new Response("event: approved\n\n", {
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (url.pathname === "/v1/connect/sessions/fixture/claim") {
        return Response.json({
          id: "key-fixture",
          api_key: key,
          namespace: "fixture",
          space: "personal",
          backend_url: backend,
          mcp_url: mcp,
        });
      }
      if (init?.method === "PATCH") return Response.json({ status: "reported" });
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
    });
  }

  const run = (...args: string[]) => main(args, PACKAGE_VERSION, Readable.from([key]));
  const connect = (...args: string[]) =>
    run("connect", "--local", "--no-browser", ...args);
  const remove = (...args: string[]) => run("disconnect", ...args);
  const revocations = () =>
    fetch.mock.calls.filter(([, init]) => init?.method === "DELETE").length;
  const cursorServer = () => readServer(file(cursor), SERVER_NAME);
  const codexServer = () => codexKey(codex).kind;
  const guide = () => join(dirname(codex), "AGENTS.md");

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "brain-managed-disconnect-"));
    cursor = join(home, ".cursor", "mcp.json");
    codex = join(home, ".codex", "config.toml");
    ownership = join(home, ".brain", "install-ownership.json");
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "codex"),
      String.raw`#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const [area, action, name] = process.argv.slice(2);
if (area === "--version") console.log("codex-cli 0.50.0");
else if (area === "mcp" && action === "remove" && name === "brain") {
  if (process.env.FIXTURE_REMOVE_FAIL) process.exit(1);
  const config = path.join(process.env.CODEX_HOME, "config.toml");
  const contents = fs.readFileSync(config, "utf8");
  fs.writeFileSync(config, contents.split(/^\[mcp_servers\.brain\]/m)[0]);
} else process.exit(2);
`,
      { mode: 0o700 },
    );
    for (const [name, value] of Object.entries({
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: dirname(codex),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      COPILOT_HOME: join(home, ".copilot"),
      XDG_CONFIG_HOME: join(home, ".config"),
      APPDATA: join(home, "appdata"),
      PATH: bin,
      BRAIN_MCP_API_KEY: undefined,
      BRAIN_MCP_BACKEND_URL: undefined,
      BRAIN_MCP_URL: undefined,
      FIXTURE_REMOVE_FAIL: undefined,
    }))
      vi.stubEnv(name, value);
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    revokeStatus = 204;
    fetch = fixture();
    vi.stubGlobal("fetch", fetch);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("preserves a shared key and skills until the last managed client is removed", async () => {
    mkdirSync(dirname(cursor), { recursive: true });
    mergeServer(file(cursor), "other", OURS_LOCAL);
    expect(await connect("--client", "cursor", "--client", "codex")).toBe(0);
    expect(readFileSync(ownership, "utf8")).not.toContain(key);
    expect(await remove("--client", "cursor")).toBe(0);
    expect(cursorServer()).toBeUndefined();
    expect(readServer(file(cursor), "other")).toEqual(OURS_LOCAL);
    expect(codexServer()).toBe("found");
    expect(existsSync(guide())).toBe(true);
    expect(existsSync(join(agentSkillsDir(), "brain-memory"))).toBe(true);
    expect(revocations()).toBe(0);
    const configBefore = readFileSync(codex, "utf8");
    expect(await remove("--dry-run")).toBe(0);
    expect(readFileSync(codex, "utf8")).toBe(configBefore);
    expect(revocations()).toBe(0);
    writeFileSync(guide(), `User instructions.\n\n${readFileSync(guide(), "utf8")}`);
    expect(await remove()).toBe(0);
    expect(codexServer()).toBe("none");
    expect(readFileSync(guide(), "utf8")).toBe("User instructions.\n");
    expect(existsSync(join(agentSkillsDir(), "brain-memory"))).toBe(false);
    expect(revocations()).toBe(1);
    expect(await remove()).toBe(0);
    expect(revocations()).toBe(1);
  });

  it.each([
    ["preserves the pre-existing marketplace", true, false],
    ["removes the managed marketplace", false, false],
    ["removes the partial install and preserves unrelated config", false, true],
  ])(
    "removes Claude Code and Codex together and %s",
    async (_label, preexisting, partial) => {
      const registration = join(home, "marketplaces.json");
      const listing = join(home, "plugins.json");
      const checkout = process.cwd();
      const manifest = join(checkout, "clients", "claude-code");
      const market = [{ name: "arc-labs", path: checkout }];
      writeFileSync(registration, JSON.stringify(preexisting ? market : []));
      const unrelated = { id: "unrelated@elsewhere", scope: "user" };
      const initialPlugins = partial ? [unrelated] : [];
      writeFileSync(listing, JSON.stringify(initialPlugins));
      writeFileSync(
        join(home, "bin", "claude"),
        String.raw`#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const command = args.slice(0, 2).join(" ");
const registry = ${JSON.stringify(registration)};
const plugins = ${JSON.stringify(listing)};
if (args[0] === "--version") console.log("fixture Claude Code");
else if (command === "mcp get") {
  console.error('No MCP server named "brain".');
  process.exitCode = 1;
} else if (args.slice(0, 3).join(" ") === "plugin marketplace list") {
  console.log(fs.readFileSync(registry, "utf8"));
} else if (args.slice(0, 3).join(" ") === "plugin marketplace add") {
  fs.writeFileSync(registry, JSON.stringify([{ name: "arc-labs", path: args[3] }]));
} else if (args.slice(0, 3).join(" ") === "plugin marketplace remove") {
  fs.writeFileSync(registry, "[]");
  console.log(JSON.stringify({ outcome: "ok" }));
} else if (args.slice(0, 3).join(" ") === "plugin marketplace update") {
  console.log("{}");
} else if (command === "plugin list") {
  console.log(fs.readFileSync(plugins, "utf8"));
} else if (command === "plugin install") {
  const entries = JSON.parse(fs.readFileSync(plugins, "utf8"));
  entries.push({
    id: "brain@arc-labs", scope: "user", version: "fixture",
    installPath: ${JSON.stringify(manifest)}
  });
  fs.writeFileSync(plugins, JSON.stringify(entries));
} else if (command === "plugin update") {
  console.log(JSON.stringify({ updateOutcome: "up_to_date" }));
} else if (command === "plugin configure") {
  if (args.includes("--values-stdin")) {
    const values = JSON.parse(fs.readFileSync(0, "utf8"));
    if (${partial}) {
      console.error("Failed to save sensitive plugin options for brain@arc-labs to secure storage");
      process.exitCode = 1;
    } else console.log(JSON.stringify({ saved: Object.keys(values) }));
  } else console.log("api_key (not set)");
} else if (command === "plugin uninstall" && args.includes("--scope") && args.includes("user")) {
  const entries = JSON.parse(fs.readFileSync(plugins, "utf8"));
  fs.writeFileSync(plugins, JSON.stringify(entries.filter(({ id }) => id !== args[2])));
  console.log(JSON.stringify({ outcome: "ok" }));
} else process.exitCode = 2;
`,
        { mode: 0o700 },
      );
      expect(
        await connect("--client", "claude-code", "--client", "codex", "--key-stdin"),
      ).toBe(partial ? 1 : 0);
      expect(JSON.parse(readFileSync(listing, "utf8"))).toHaveLength(
        initialPlugins.length + 1,
      );
      expect(codexServer()).toBe("found");
      expect(await remove("--dry-run")).toBe(0);
      expect(JSON.parse(readFileSync(listing, "utf8"))).toHaveLength(
        initialPlugins.length + 1,
      );
      expect(codexServer()).toBe("found");
      expect(await remove()).toBe(0);
      expect(JSON.parse(readFileSync(listing, "utf8"))).toEqual(initialPlugins);
      expect(JSON.parse(readFileSync(registration, "utf8"))).toEqual(
        preexisting ? market : [],
      );
      expect(codexServer()).toBe("none");
      expect(revocations()).toBe(0);
    },
  );

  it("leaves the supplied key active and dry-run changes no files", async () => {
    expect(await connect("--client", "cursor", "--key-stdin")).toBe(0);
    const before = [cursor, ownership].map((path) => readFileSync(path, "utf8"));
    expect(await remove("--dry-run")).toBe(0);
    expect([cursor, ownership].map((path) => readFileSync(path, "utf8"))).toEqual(before);
    expect(await remove()).toBe(0);
    expect(cursorServer()).toBeUndefined();
    expect(revocations()).toBe(0);
  });

  it("preserves a changed MCP entry and then preserves edited skills during cleanup", async () => {
    expect(await connect("--client", "cursor")).toBe(0);
    const server = cursorServer();
    if (!server) throw new Error("Missing fixture server");
    mergeServer(file(cursor), SERVER_NAME, OURS_REMOTE);
    expect(await remove()).toBe(0);
    expect(cursorServer()).toEqual(OURS_REMOTE);
    expect(revocations()).toBe(0);
    mergeServer(file(cursor), SERVER_NAME, server);
    const extra = join(agentSkillsDir(), "brain-memory", "user.txt");
    writeFileSync(extra, "user content");
    expect(await remove("--keep-key")).toBe(0);
    expect(readFileSync(extra, "utf8")).toBe("user content");
    expect(cursorServer()).toBeUndefined();
    expect(revocations()).toBe(0);
  });

  it("preserves unproven installs with missing or corrupt ownership", async () => {
    expect(await connect("--client", "cursor")).toBe(0);
    rmSync(ownership);
    expect(await remove("--client", "cursor")).toBe(0);
    expect(cursorServer()).toBeDefined();
    writeFileSync(ownership, "broken");
    expect(await remove("--client", "cursor")).toBe(1);
    expect(cursorServer()).toBeDefined();
    expect(revocations()).toBe(0);
  });

  it("preserves a handoff credential when another client's config is unreadable", async () => {
    expect(await connect("--client", "cursor")).toBe(0);
    mkdirSync(dirname(codex), { recursive: true });
    writeFileSync(codex, "[broken");
    expect(await remove("--client", "cursor")).toBe(0);
    expect(cursorServer()).toBeUndefined();
    expect(readFileSync(codex, "utf8")).toBe("[broken");
    expect(revocations()).toBe(0);
  });

  it("retries a failed revoke and does not repeat it after a failed local removal", async () => {
    expect(await connect("--client", "codex")).toBe(0);
    revokeStatus = 503;
    expect(await remove()).toBe(1);
    expect(codexServer()).toBe("found");
    expect(revocations()).toBe(1);
    revokeStatus = 204;
    vi.stubEnv("FIXTURE_REMOVE_FAIL", "1");
    expect(await remove()).toBe(1);
    expect(codexServer()).toBe("found");
    expect(revocations()).toBe(2);
    vi.stubEnv("FIXTURE_REMOVE_FAIL", undefined);
    expect(await remove()).toBe(0);
    expect(codexServer()).toBe("none");
    expect(revocations()).toBe(2);
  });

  it("refuses a managed install when ownership cannot be published", async () => {
    mkdirSync(ownership, { recursive: true });
    expect(await connect("--client", "cursor", "--key-stdin")).toBe(1);
    expect(cursorServer()).toBeUndefined();
    expect(existsSync(agentSkillsDir())).toBe(false);
  });
});

describe("finding the key in Codex's config", () => {
  let codexHome: string;
  let config: string;

  beforeEach(() => {
    codexHome = mkdtempSync(join(tmpdir(), "brain-disconnect-codex-"));
    config = join(codexHome, "config.toml");
    vi.stubEnv("CODEX_HOME", codexHome);
    vi.stubEnv("BRAIN_CODEX_KEY", undefined);
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const REMOTE_TOML = [
    "[mcp_servers.brain]",
    'url = "http://127.0.0.1:8765/mcp"',
    "[mcp_servers.brain.http_headers]",
    'Authorization = "Bearer brain_codex1"',
    'X-Brain-Space = "machine"',
    "",
  ].join("\n");

  it("reads the bearer from http_headers", () => {
    writeFileSync(config, REMOTE_TOML);
    expect(codexKey(config)).toEqual({
      kind: "found",
      key: "brain_codex1",
      backendUrl: undefined,
    });
  });

  it("reads the key and backend from a stdio entry's env", () => {
    writeFileSync(
      config,
      [
        "[mcp_servers.brain]",
        'command = "npx"',
        'args = ["-y", "@brain-db/mcp", "--stdio"]',
        "[mcp_servers.brain.env]",
        'BRAIN_MCP_BACKEND_URL = "http://127.0.0.1:8080/"',
        'BRAIN_MCP_API_KEY = "brain_codex2"',
        "",
      ].join("\n"),
    );
    expect(codexKey(config)).toEqual({
      kind: "found",
      key: "brain_codex2",
      backendUrl: "http://127.0.0.1:8080",
    });
  });

  it.each([
    ["bearer_token_env_var", 'bearer_token_env_var = "BRAIN_CODEX_KEY"'],
    [
      "env_http_headers",
      '[mcp_servers.brain.env_http_headers]\nAuthorization = "BRAIN_CODEX_KEY"',
    ],
  ])("reads the key from the variable %s names", (_label, line) => {
    writeFileSync(config, `[mcp_servers.brain]\nurl = "http://h/mcp"\n${line}\n`);
    expect(codexKey(config).kind).toBe("unreadable");
    vi.stubEnv("BRAIN_CODEX_KEY", "Bearer brain_codex3");
    expect(codexKey(config)).toEqual({
      kind: "found",
      key: "brain_codex3",
      backendUrl: undefined,
    });
  });

  it("finds nothing without a brain entry, or with a foreign bearer", () => {
    expect(codexKey(config)).toEqual({ kind: "none" });
    writeFileSync(config, REMOTE_TOML.replace("brain_codex1", "someone-else"));
    expect(codexKey(config)).toEqual({ kind: "none" });
  });
});
