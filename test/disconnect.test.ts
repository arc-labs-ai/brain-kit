import { fork, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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
import { INSTALL_OWNERSHIP_LOCK } from "../src/clients/install-ownership.js";
import { installSkills, removeSkills } from "../src/clients/skills.js";
import { NATIVE_CLIENT_ID } from "../src/clients/targets.js";
import { EXIT_CODE } from "../src/exit-code.js";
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
        return Response.json({
          namespace: "fixture",
          space: "personal",
          space_id: "018f23b9-5b80-7000-8000-000000000001",
        });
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
    home = realpathSync(mkdtempSync(join(tmpdir(), "brain-managed-disconnect-")));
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

  const ownershipChildTimeout = 40_000;
  const forceTerminate = "SIGKILL";

  it(
    "ownership lock recovers after forced termination and excludes racing retries",
    async ({ onTestFinished }) => {
      expect(await connect("--client", "cursor")).toBe(0);
      const configBefore = readFileSync(cursor, "utf8");
      const recordBefore = readFileSync(ownership, "utf8");
      const revoking = "revoking";
      const preload = join(home, "hold-revoke.mjs");
      writeFileSync(
        preload,
        `globalThis.fetch = async (input, init) => {
        const url = new URL(input);
        if (url.origin !== ${JSON.stringify(backend)} ||
            url.pathname !== "/v1/connect/keys/self" || init?.method !== "DELETE") {
          throw new Error("Unexpected fixture request");
        }
        await new Promise((resolve) => {
          process.once("message", resolve);
          process.send(${JSON.stringify(revoking)});
        });
        return new Response(null, { status: 503 });
      };`,
      );

      const launch = (...args: string[]) => {
        const child = fork(
          resolve("dist/bin.js"),
          ["disconnect", "--client", "cursor", ...args],
          {
            execArgv: ["--import", preload],
            silent: true,
            timeout: ownershipChildTimeout,
            killSignal: forceTerminate,
          },
        );
        let output = "";
        child.stdout?.on("data", (chunk: Buffer) => {
          output += chunk.toString();
        });
        child.stderr?.on("data", (chunk: Buffer) => {
          output += chunk.toString();
        });
        const done = new Promise<{
          code: number | null;
          signal: NodeJS.Signals | null;
          output: string;
        }>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code, signal) => resolve({ code, signal, output }));
        });
        onTestFinished(async () => {
          if (
            child.exitCode === null &&
            child.signalCode === null &&
            !child.kill(forceTerminate)
          ) {
            throw new Error("Could not terminate ownership fixture child");
          }
          await done;
        });
        const ready = Promise.race([
          new Promise<typeof revoking>((resolve, reject) =>
            child.once("message", (message) => {
              if (message === revoking) resolve(message);
              else reject(new Error("Unexpected ownership fixture message"));
            }),
          ),
          done,
        ]);
        return { child, done, ready };
      };

      const holder = launch();
      expect(await holder.ready).toBe(revoking);
      const busy = await launch().ready;
      expect(busy).toMatchObject({ code: 3 });
      if (busy === revoking) throw new Error("Contender entered revocation");
      expect(busy.output).toContain(
        "Another Brain installation operation is in progress.",
      );
      expect(busy.output).toContain("then retry");
      expect(holder.child.kill(forceTerminate)).toBe(true);
      expect(await holder.done).toMatchObject({ code: null, signal: forceTerminate });

      const first = launch();
      const second = launch();
      const loser = await Promise.race([
        first.done.then((result) => ({ result, winner: second })),
        second.done.then((result) => ({ result, winner: first })),
      ]);
      expect(loser.result.code).toBe(3);
      expect(loser.result.output).toContain(
        "Another Brain installation operation is in progress.",
      );
      expect(await loser.winner.ready).toBe(revoking);
      expect(readFileSync(cursor, "utf8")).toBe(configBefore);
      expect(readFileSync(ownership, "utf8")).toBe(recordBefore);

      loser.winner.child.send("release");
      const refused = await loser.winner.done;
      expect(refused.code).toBe(1);
      expect(refused.output).toContain("Credential revocation failed");
      expect(await launch("--keep-key").done).toMatchObject({ code: 0 });
      expect(cursorServer()).toBeUndefined();
      expect(JSON.parse(readFileSync(ownership, "utf8"))).toEqual([]);
      const lockPath = join(dirname(ownership), INSTALL_OWNERSHIP_LOCK);
      rmSync(lockPath);
      mkdirSync(lockPath);
      const ioFailure = await launch("--keep-key").done;
      expect(ioFailure.code).toBe(1);
      expect(ioFailure.output).toContain("Could not access installation ownership.");
    },
    2 * ownershipChildTimeout,
  );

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

  const newGrant = "brain_new_disposable_fixture";
  const newVersion = "9.8.7";
  const manifestPath = ".claude-plugin/plugin.json";

  function isolatedClaudeCli(packaged: boolean) {
    const cli = join(home, "cli");
    const marketplace = packaged ? join(home, "marketplace") : cli;
    mkdirSync(cli);
    if (packaged) mkdirSync(marketplace);
    for (const path of ["dist", "package.json"])
      cpSync(resolve(path), join(cli, path), { recursive: true });
    for (const path of ["skills", "node_modules"]) {
      symlinkSync(resolve(path), join(cli, path), "junction");
    }
    for (const path of [".claude-plugin", "clients"]) {
      cpSync(resolve(path), join(marketplace, path), { recursive: true });
    }
    return { cli: join(cli, "dist/bin.js"), marketplace, packaged };
  }

  function claudeFixture(
    preexisting = false,
    partial = false,
    isolated?: ReturnType<typeof isolatedClaudeCli>,
  ) {
    const registration = join(home, "marketplaces.json");
    const listing = join(home, "plugins.json");
    const options = join(home, "plugin-options.json");
    const checkout = isolated?.marketplace ?? process.cwd();
    const manifest = join(checkout, "clients", "claude-code");
    const market = [{ name: "arc-labs", path: checkout, installLocation: checkout }];
    writeFileSync(registration, JSON.stringify(preexisting ? market : []));
    const unrelated = { id: "unrelated@elsewhere", scope: "user" };
    const initialPlugins = partial ? [unrelated] : [];
    writeFileSync(listing, JSON.stringify(initialPlugins));
    writeFileSync(
      join(home, "bin", "claude"),
      String.raw`#!${process.execPath}
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const command = args.slice(0, 2).join(" ");
const registry = ${JSON.stringify(registration)};
const plugins = ${JSON.stringify(listing)};
const options = ${JSON.stringify(options)};
const sourceRoot = ${JSON.stringify(manifest)};
const packaged = ${isolated?.packaged ?? false};
const manifestPath = ${JSON.stringify(manifestPath)};
const current = () => JSON.parse(fs.readFileSync(plugins, "utf8")).find(({ id }) => id === "brain@arc-labs");
const installPath = (version) => process.env.CLAUDE_CONFIG_DIR + "/plugins/cache/arc-labs/brain/" + version;
const readOptions = () => fs.existsSync(options) ? JSON.parse(fs.readFileSync(options, "utf8")) : {};
if (args[0] === "--version") console.log("fixture Claude Code");
else if (args[0] === "--init-only") {
  if (process.env.FIXTURE_CLAUDE_UNREADABLE) process.exit(1);
  const active = current();
  const root = active.readFromFolder ?? active.installPath;
  const env = { ...process.env, CLAUDE_PLUGIN_ROOT: root };
  for (const [name, value] of Object.entries(readOptions())) {
    env["CLAUDE_PLUGIN_OPTION_" + name.toUpperCase()] = value;
  }
  const result = spawnSync(process.execPath, [root + "/hooks/brain-hook.mjs", "session-start"], { env });
  process.exitCode = result.status ?? 1;
} else if (command === "mcp get") {
  console.error('No MCP server named "brain".');
  process.exitCode = 1;
} else if (args.slice(0, 3).join(" ") === "plugin marketplace list") {
  console.log(fs.readFileSync(registry, "utf8"));
} else if (args.slice(0, 3).join(" ") === "plugin marketplace add") {
  const registration = packaged
    ? { repo: args[3], installLocation: ${JSON.stringify(checkout)} }
    : { path: args[3], installLocation: args[3] };
  fs.writeFileSync(registry, JSON.stringify([{ name: "arc-labs", ...registration }]));
} else if (args.slice(0, 3).join(" ") === "plugin marketplace remove") {
  fs.writeFileSync(registry, "[]");
  console.log(JSON.stringify({ outcome: "ok" }));
} else if (args.slice(0, 3).join(" ") === "plugin marketplace update") {
  console.log("{}");
} else if (command === "plugin list") {
  console.log(fs.readFileSync(plugins, "utf8"));
} else if (command === "plugin install") {
  const entries = JSON.parse(fs.readFileSync(plugins, "utf8"));
  const manifest = JSON.parse(fs.readFileSync(sourceRoot + "/" + manifestPath, "utf8"));
  const cache = installPath(manifest.version);
  fs.cpSync(sourceRoot, cache, { recursive: true });
  entries.push({
    id: "brain@arc-labs", scope: "user", version: manifest.version, enabled: true,
    installPath: cache, ...(packaged ? {} : { readFromFolder: sourceRoot }),
    mcpServers: manifest.mcpServers
  });
  fs.writeFileSync(plugins, JSON.stringify(entries));
  if (process.env.FIXTURE_CRASH_AFTER_PLUGIN_INSTALL) process.kill(process.ppid, "SIGKILL");
} else if (command === "plugin update") {
  if (process.env[${JSON.stringify(beforeRefreshEnv)}]) {
    process.kill(process.ppid, "SIGKILL");
    process.exit(1);
  }
  const entries = JSON.parse(fs.readFileSync(plugins, "utf8"));
  const active = current();
  const manifest = JSON.parse(fs.readFileSync(sourceRoot + "/" + manifestPath, "utf8"));
  const updated = manifest.version !== active.version;
  if (updated) fs.cpSync(sourceRoot, installPath(manifest.version), { recursive: true });
  if (updated || process.env.FIXTURE_CRASH_AFTER_PLUGIN_REFRESH) {
    const next = { ...active, version: manifest.version, installPath: installPath(manifest.version),
      mcpServers: manifest.mcpServers, lastUpdated: new Date().toISOString() };
    fs.writeFileSync(plugins, JSON.stringify(entries.map((entry) => entry.id === active.id ? next : entry)));
  }
  if (process.env.FIXTURE_CRASH_AFTER_PLUGIN_REFRESH) process.kill(process.ppid, "SIGKILL");
  console.log(JSON.stringify({ updateOutcome: updated ? "updated" : "up_to_date" }));
} else if (command === "plugin configure") {
  if (args.includes("--values-stdin")) {
    const values = JSON.parse(fs.readFileSync(0, "utf8"));
    if (process.env.FIXTURE_CRASH_BEFORE_PLUGIN_OPTIONS) {
      process.kill(process.ppid, "SIGKILL");
      process.exit(1);
    }
    if (${partial}) {
      console.error("Failed to save sensitive plugin options for brain@arc-labs to secure storage");
      process.exitCode = 1;
    } else {
      fs.writeFileSync(options, JSON.stringify(values));
      if (process.env.FIXTURE_CRASH_AFTER_PLUGIN_OPTIONS) process.kill(process.ppid, "SIGKILL");
      console.log(JSON.stringify({ saved: Object.keys(values) }));
    }
  } else if (args.includes("--json")) {
    const values = readOptions();
    console.log(JSON.stringify({ pluginId: args[2], inputs: { ...values, api_key: "" }, configured: Object.keys(values) }));
  } else console.log(fs.existsSync(options) ? "api_key (set)" : "api_key (not set)");
} else if (command === "plugin uninstall" && args.includes("--scope") && args.includes("user")) {
  const entries = JSON.parse(fs.readFileSync(plugins, "utf8"));
  fs.writeFileSync(plugins, JSON.stringify(entries.filter(({ id }) => id !== args[2])));
  fs.rmSync(options, { force: true });
  console.log(JSON.stringify({ outcome: "ok" }));
} else process.exitCode = 2;
`,
      { mode: 0o700 },
    );
    return { registration, listing, options, initialPlugins, market, manifest };
  }

  const beforeRefresh = "before refresh";
  const beforeRefreshEnv = "FIXTURE_CRASH_BEFORE_PLUGIN_REFRESH";

  type InterruptStage =
    | typeof beforeRefresh
    | "codex"
    | "plugin"
    | "refresh"
    | "before options"
    | "options";

  function fixtureConnect(
    client: string,
    stage?: InterruptStage,
    cli = resolve("dist/bin.js"),
    grant: string | null = key,
  ) {
    const preload = join(home, "interrupt-install.mjs");
    writeFileSync(
      preload,
      `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      globalThis.fetch = async (input) => {
        const url = new URL(input);
        if (url.origin === ${JSON.stringify(backend)} && url.pathname === "/v1/connect/config")
          return Response.json({ backend_url: ${JSON.stringify(backend)}, mcp_url: ${JSON.stringify(mcp)} });
        if (url.origin === ${JSON.stringify(backend)} && url.pathname === "/v1/whoami")
          return Response.json({ namespace: "fixture", space: "personal", space_id: "018f23b9-5b80-7000-8000-000000000001" });
        if (url.origin === ${JSON.stringify(backend)}) {
          switch (url.pathname) {
            case "/v1/connect/sessions":
              return Response.json({ session_id: "fixture", session_secret: "fixture-secret",
                user_code: "WXYZ-2345", approve_url: url.origin + "/approve",
                expires_at: new Date(Date.now() + 60000).toISOString() },
                { status: 201, headers: { Location: "/v1/connect/sessions/fixture" } });
            case "/v1/connect/sessions/fixture/stream":
              return new Response("event: approved\\n\\n", { headers: { "content-type": "text/event-stream" } });
            case "/v1/connect/sessions/fixture/claim":
              return Response.json({ id: "key-fixture", api_key: ${JSON.stringify(key)},
                namespace: "fixture", space: "personal", backend_url: url.origin, mcp_url: ${JSON.stringify(mcp)} });
            case "/v1/connect/sessions/fixture":
              return Response.json({ status: "reported" });
          }
        }
        throw new Error("Unexpected fixture request");
      };
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        rename(from, to);
        if (to === ${JSON.stringify(stage === "codex" ? codex : null)}) process.kill(process.pid, "SIGKILL");
      };
      syncBuiltinESMExports();
    `,
    );
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        preload,
        cli,
        "connect",
        "--local",
        "--no-browser",
        "--client",
        client,
        ...(grant === null ? [] : ["--key-stdin"]),
      ],
      {
        env: {
          ...process.env,
          [beforeRefreshEnv]: stage === beforeRefresh ? "1" : "",
          FIXTURE_CRASH_AFTER_PLUGIN_REFRESH: stage === "refresh" ? "1" : "",
          FIXTURE_CRASH_AFTER_PLUGIN_INSTALL: stage === "plugin" ? "1" : "",
          FIXTURE_CRASH_BEFORE_PLUGIN_OPTIONS: stage === "before options" ? "1" : "",
          FIXTURE_CRASH_AFTER_PLUGIN_OPTIONS: stage === "options" ? "1" : "",
        },
        input: grant === null ? "" : `${grant}\n`,
        encoding: "utf8",
        timeout: 12_000,
        killSignal: "SIGTERM",
      },
    );
    expect(result.error).toBeUndefined();
    for (const credential of [key, grant]) {
      if (credential) expect(result.stdout + result.stderr).not.toContain(credential);
    }
    return result;
  }

  function interruptConnect(client: string, stage: InterruptStage) {
    const result = fixtureConnect(client, stage);
    expect(result.status).toBeNull();
    expect(result.signal).toBe("SIGKILL");
    expect(JSON.parse(readFileSync(ownership, "utf8"))).toEqual([]);
    const pending = join(home, ".brain", `pending-${client}-install.json`);
    const intent = readFileSync(pending, "utf8");
    expect(intent).not.toContain(key);
    return { pending, intent };
  }

  it.each([false, true])(
    "installation recovery after a Codex config write, substituted=%s",
    async (substituted) => {
      const { pending, intent } = interruptConnect("codex", "codex");
      expect(codexServer()).toBe("found");
      if (substituted) {
        const changed = readFileSync(codex, "utf8").replace(mcp, `${mcp}/foreign`);
        writeFileSync(codex, changed);
        expect(await connect("--client", "codex", "--key-stdin")).toBe(1);
        expect(await remove("--client", "codex")).toBe(1);
        expect(process.stderr.write).toHaveBeenCalledWith(
          expect.stringContaining("Installation recovery (native configuration)"),
        );
        expect(readFileSync(codex, "utf8")).toBe(changed);
        expect(readFileSync(pending, "utf8")).toBe(intent);
        expect(JSON.parse(readFileSync(ownership, "utf8"))).toEqual([]);
      } else {
        expect(await connect("--client", "codex", "--key-stdin")).toBe(0);
        expect(existsSync(pending)).toBe(false);
        expect(await remove("--client", "codex")).toBe(0);
        expect(codexServer()).toBe("none");
      }
      expect(revocations()).toBe(0);
    },
  );

  it.each([false, true])(
    "installation recovery after a Claude partial plugin write, substituted=%s",
    async (substituted) => {
      const { registration, listing, options, initialPlugins } = claudeFixture(
        false,
        true,
      );
      const { pending, intent } = interruptConnect("claude-code", "plugin");
      expect(existsSync(options)).toBe(false);
      const plugins = JSON.parse(readFileSync(listing, "utf8"));
      expect(plugins).toHaveLength(initialPlugins.length + 1);
      if (substituted) {
        writeFileSync(options, JSON.stringify({ brain_space: "foreign" }));
        const paths = [listing, registration, options];
        const before = paths.map((path) => readFileSync(path, "utf8"));
        expect(await remove("--client", "claude-code")).toBe(1);
        expect(process.stderr.write).toHaveBeenCalledWith(
          expect.stringContaining(
            "Installation recovery (Claude plugin installation): The native entry changed.",
          ),
        );
        expect(paths.map((path) => readFileSync(path, "utf8"))).toEqual(before);
        expect(readFileSync(pending, "utf8")).toBe(intent);
      } else {
        expect(await remove("--client", "claude-code")).toBe(0);
        expect(JSON.parse(readFileSync(listing, "utf8"))).toEqual(initialPlugins);
        expect(JSON.parse(readFileSync(registration, "utf8"))).toEqual([]);
        expect(existsSync(pending)).toBe(false);
      }
      expect(revocations()).toBe(0);
    },
  );

  it.each([false, true])(
    "disconnect after two interrupted installs, substituted=%s",
    async (substituted) => {
      const client = NATIVE_CLIENT_ID.CLAUDE_CODE;
      const { registration, listing, options } = claudeFixture();
      const pending = join(home, ".brain", `pending-${client}-install.json`);
      for (const stage of ["plugin", "refresh"] as const) {
        const result = fixtureConnect(client, stage, undefined, null);
        expect(result.signal, result.stderr).toBe(forceTerminate);
        expect(existsSync(options)).toBe(false);
        expect(JSON.parse(readFileSync(ownership, "utf8"))).toEqual([]);
      }
      if (substituted) {
        writeFileSync(options, JSON.stringify({ api_key: newGrant }));
        const paths = [registration, listing, options, pending, ownership];
        const before = paths.map((path) => readFileSync(path, "utf8"));
        expect(await remove("--client", client)).toBe(EXIT_CODE.FAILURE);
        expect(process.stderr.write).toHaveBeenCalledWith(
          expect.stringContaining(
            "The native entry changed. Preserved the installation.",
          ),
        );
        expect(paths.map((path) => readFileSync(path, "utf8"))).toEqual(before);
      } else {
        expect(await remove("--client", client)).toBe(EXIT_CODE.SUCCESS);
        expect(JSON.parse(readFileSync(listing, "utf8"))).toEqual([]);
        expect(JSON.parse(readFileSync(registration, "utf8"))).toEqual([]);
        expect(existsSync(options)).toBe(false);
        expect(existsSync(pending)).toBe(false);
      }
      expect(revocations()).toBe(0);
    },
    ownershipChildTimeout,
  );

  it("installation recovery after Claude saves the workspace options", async () => {
    const { registration, listing, options } = claudeFixture();
    const { pending } = interruptConnect("claude-code", "options");
    expect(existsSync(options)).toBe(true);
    expect(await remove("--client", "claude-code")).toBe(0);
    expect(existsSync(options)).toBe(false);
    expect(existsSync(pending)).toBe(false);
    expect(JSON.parse(readFileSync(listing, "utf8"))).toEqual([]);
    expect(JSON.parse(readFileSync(registration, "utf8"))).toEqual([]);
    expect(revocations()).toBe(0);
  });

  it.each([
    ["packaged install", "connect", "none"],
    ["packaged install", "disconnect", "none"],
    ["packaged install", "connect", "manifest"],
    ["packaged install", "disconnect", "marketplace"],
    ["metadata refresh", "connect", "none"],
    ["metadata refresh", "disconnect", "none"],
    ["metadata refresh", "connect", "scope"],
    ["metadata refresh", "disconnect", "route"],
    ["version refresh", "connect", "none"],
    ["version refresh", "disconnect", "none"],
    ["version refresh", "connect", "options"],
    ["version refresh", "disconnect", "options"],
  ] as const)(
    "installation recovery of interrupted Claude %s via %s with %s substitution",
    async (boundary, retry, substitution) => {
      const packaged = boundary === "packaged install";
      const versionChange = boundary === "version refresh";
      const isolated = isolatedClaudeCli(packaged);
      const {
        listing,
        registration,
        options,
        manifest: sourceRoot,
      } = claudeFixture(false, false, isolated);
      if (!packaged) {
        const initial = fixtureConnect(
          NATIVE_CLIENT_ID.CLAUDE_CODE,
          undefined,
          isolated.cli,
          null,
        );
        expect(initial.status, initial.stderr).toBe(EXIT_CODE.SUCCESS);
        expect(JSON.parse(readFileSync(ownership, "utf8"))[0].origin).toBe("handoff");
      }

      if (versionChange) {
        const path = join(sourceRoot, manifestPath);
        const manifest = JSON.parse(readFileSync(path, "utf8"));
        writeFileSync(path, JSON.stringify({ ...manifest, version: newVersion }));
      }
      const pending = join(
        home,
        ".brain",
        `pending-${NATIVE_CLIENT_ID.CLAUDE_CODE}-install.json`,
      );
      const interrupted = fixtureConnect(
        NATIVE_CLIENT_ID.CLAUDE_CODE,
        packaged ? "plugin" : "refresh",
        isolated.cli,
        newGrant,
      );
      expect(interrupted.signal, interrupted.stderr).toBe(forceTerminate);
      const entries = JSON.parse(readFileSync(listing, "utf8"));
      const [active] = entries;
      if (versionChange) expect(active.version).toBe(newVersion);
      if (packaged) expect(existsSync(options)).toBe(false);
      else expect(JSON.parse(readFileSync(options, "utf8")).api_key).toBe(key);

      const manifest = join(active.readFromFolder ?? active.installPath, manifestPath);
      if (substitution === "manifest") {
        const document = JSON.parse(readFileSync(manifest, "utf8"));
        writeFileSync(manifest, JSON.stringify({ ...document, description: "foreign" }));
      }
      if (substitution === "marketplace") {
        writeFileSync(
          registration,
          JSON.stringify([{ name: "arc-labs", repo: "foreign/brain" }]),
        );
      }
      if (substitution === "scope" || substitution === "route") {
        const change =
          substitution === "scope"
            ? { scope: "project" }
            : { mcpServers: { brain: { ...active.mcpServers.brain, url: mcp } } };
        writeFileSync(listing, JSON.stringify([{ ...active, ...change }]));
      }
      if (substitution === "options") {
        const configured = JSON.parse(readFileSync(options, "utf8"));
        writeFileSync(options, JSON.stringify({ ...configured, api_key: newGrant }));
      }

      const paths = [listing, registration, options, manifest, pending, ownership];
      const evidence = () =>
        paths.map((path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined));
      const before = evidence();
      const refused = substitution !== "none";
      if (retry === "connect") {
        const result = fixtureConnect(
          NATIVE_CLIENT_ID.CLAUDE_CODE,
          undefined,
          isolated.cli,
          newGrant,
        );
        expect(result.status, result.stderr).toBe(
          refused ? EXIT_CODE.FAILURE : EXIT_CODE.SUCCESS,
        );
        if (refused)
          expect(result.stderr).toContain("Installation recovery (Claude plugin");
      } else {
        expect(await remove("--client", NATIVE_CLIENT_ID.CLAUDE_CODE)).toBe(
          refused ? EXIT_CODE.FAILURE : EXIT_CODE.SUCCESS,
        );
        if (refused)
          expect(process.stderr.write).toHaveBeenCalledWith(
            expect.stringContaining("Installation recovery (Claude plugin"),
          );
      }
      if (refused) {
        expect(evidence()).toEqual(before);
      } else {
        expect(existsSync(pending)).toBe(false);
        if (retry === "connect") {
          expect(JSON.parse(readFileSync(options, "utf8")).api_key).toBe(newGrant);
          expect(JSON.parse(readFileSync(ownership, "utf8"))[0].origin).toBe("supplied");
          expect(await remove("--client", NATIVE_CLIENT_ID.CLAUDE_CODE)).toBe(
            EXIT_CODE.SUCCESS,
          );
        }
        expect(JSON.parse(readFileSync(listing, "utf8"))).toEqual([]);
        expect(JSON.parse(readFileSync(registration, "utf8"))).toEqual([]);
      }
      expect(revocations()).toBe(!refused && !packaged && retry === "disconnect" ? 1 : 0);
    },
    ownershipChildTimeout,
  );

  it.each([
    [beforeRefresh, "verified"],
    ["refresh", "verified"],
    ["before options", "verified"],
    ["options", "verified"],
    [beforeRefresh, "unreadable"],
    [beforeRefresh, "missing"],
  ] as const)(
    "disconnect after an interrupted Claude refresh (%s, %s ownership)",
    async (stage, proof) => {
      const client = NATIVE_CLIENT_ID.CLAUDE_CODE;
      const isolated = isolatedClaudeCli(false);
      const { listing, registration, options, manifest } = claudeFixture(
        false,
        false,
        isolated,
      );
      const initial = fixtureConnect(client, undefined, isolated.cli, null);
      expect(initial.status, initial.stderr).toBe(EXIT_CODE.SUCCESS);
      const source = join(manifest, manifestPath);
      const document = JSON.parse(readFileSync(source, "utf8"));
      writeFileSync(source, JSON.stringify({ ...document, version: newVersion }));
      const interrupted = fixtureConnect(
        client,
        stage,
        isolated.cli,
        stage === "options" ? null : newGrant,
      );
      expect(interrupted.signal, interrupted.stderr).toBe(forceTerminate);
      const [active] = JSON.parse(readFileSync(listing, "utf8"));
      expect(active.version).toBe(
        stage === beforeRefresh ? document.version : newVersion,
      );
      expect(JSON.parse(readFileSync(options, "utf8")).api_key).toBe(key);
      const pending = join(home, ".brain", ["pending", client, "install.json"].join("-"));
      if (proof !== "verified") {
        const cached = join(active.installPath, manifestPath);
        if (proof === "unreadable") writeFileSync(cached, "{");
        else rmSync(cached);
        const paths = [listing, registration, options, pending, ownership];
        const original = paths.map((path) => readFileSync(path, "utf8"));
        expect(await remove("--client", client)).toBe(EXIT_CODE.FAILURE);
        expect(process.stderr.write).toHaveBeenCalledWith(
          expect.stringContaining("Preserved the installation."),
        );
        expect(paths.map((path) => readFileSync(path, "utf8"))).toEqual(original);
        expect(revocations()).toBe(0);
        return;
      }

      expect(await remove("--client", client)).toBe(EXIT_CODE.SUCCESS);
      expect(JSON.parse(readFileSync(listing, "utf8"))).toEqual([]);
      expect(JSON.parse(readFileSync(registration, "utf8"))).toEqual([]);
      expect(existsSync(options)).toBe(false);
      expect(existsSync(pending)).toBe(false);
      expect(JSON.parse(readFileSync(ownership, "utf8"))).toEqual([]);
      expect(revocations()).toBe(1);
    },
    ownershipChildTimeout,
  );

  it(
    "installation recovery of interrupted Claude refresh keeps ownership across the options checkpoint",
    async () => {
      const { options } = claudeFixture();
      expect(await connect("--client", "claude-code")).toBe(0);
      const before = JSON.parse(readFileSync(ownership, "utf8"))[0];
      const interrupted = fixtureConnect("claude-code", "refresh", undefined, newGrant);
      expect(interrupted.signal, interrupted.stderr).toBe(forceTerminate);
      const retry = fixtureConnect("claude-code", "before options", undefined, newGrant);
      expect(retry.signal, retry.stderr).toBe(forceTerminate);

      const recovered = JSON.parse(readFileSync(ownership, "utf8"))[0];
      expect(recovered).toEqual({ ...before, server: recovered.server });
      expect(recovered.server).not.toBe(before.server);
      expect(JSON.parse(readFileSync(options, "utf8")).api_key).toBe(key);
      expect(await remove("--client", "claude-code")).toBe(0);
      expect(revocations()).toBe(1);
    },
    ownershipChildTimeout,
  );

  it(
    "installation recovery refuses an unverifiable packaged Claude candidate before installation",
    () => {
      const isolated = isolatedClaudeCli(true);
      const { listing, options } = claudeFixture(false, false, isolated);
      writeFileSync(
        join(isolated.marketplace, ".claude-plugin", "marketplace.json"),
        "{}",
      );
      const result = fixtureConnect("claude-code", "plugin", isolated.cli);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain("Could not verify the planned Brain plugin");
      expect(JSON.parse(readFileSync(listing, "utf8"))).toEqual([]);
      expect(existsSync(options)).toBe(false);
    },
    ownershipChildTimeout,
  );

  it.each([
    ["preserves the pre-existing marketplace", true, false],
    ["removes the managed marketplace", false, false],
    ["removes the partial install and preserves unrelated config", false, true],
  ])(
    "removes Claude Code and Codex together and %s",
    async (_label, preexisting, partial) => {
      const { registration, listing, initialPlugins, market } = claudeFixture(
        preexisting,
        partial,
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

  it("revokes the final Claude handoff exactly once after a denied attempt", async () => {
    const { listing, registration, options } = claudeFixture();
    expect(await connect("--client", "claude-code")).toBe(0);
    const paths = [listing, registration, options, ownership];
    const before = paths.map((path) => readFileSync(path, "utf8"));
    expect(await remove("--dry-run")).toBe(0);
    expect(revocations()).toBe(0);
    revokeStatus = 403;
    expect(await remove()).toBe(1);
    expect(revocations()).toBe(1);
    expect(paths.map((path) => readFileSync(path, "utf8"))).toEqual(before);
    revokeStatus = 204;
    expect(await remove()).toBe(0);
    expect(await remove()).toBe(0);
    expect(revocations()).toBe(2);
    expect(JSON.parse(readFileSync(listing, "utf8"))).toEqual([]);
    expect(existsSync(options)).toBe(false);
  });

  it("preserves Claude options changed during revocation and retries cleanup without revoking again", async () => {
    const { listing, registration, options } = claudeFixture();
    expect(await connect("--client", "claude-code")).toBe(0);
    const before = readFileSync(options, "utf8");
    const changed = JSON.stringify({ ...JSON.parse(before), brain_space: "edited" });
    const respond = fetch.getMockImplementation();
    if (!respond) throw new Error("Missing fetch fixture");
    fetch.mockImplementation(async (input, init) => {
      const response = await respond(input, init);
      if (init?.method === "DELETE") writeFileSync(options, changed);
      return response;
    });
    expect(await remove()).toBe(1);
    expect(revocations()).toBe(1);
    expect(readFileSync(options, "utf8")).toBe(changed);
    expect(JSON.parse(readFileSync(listing, "utf8"))).toHaveLength(1);
    expect(JSON.parse(readFileSync(registration, "utf8"))).toHaveLength(1);
    writeFileSync(options, before);
    expect(await remove()).toBe(0);
    expect(revocations()).toBe(1);
  });

  const optionChanges = [
    ["mcp_url", "http://127.0.0.1:8765/changed"],
    ["brain_url", "http://127.0.0.1:8081"],
    ["brain_space", "changed"],
    ["api_key", "brain_changed_fixture"],
  ] as const;

  it.each(
    [false, true].flatMap((partial) =>
      optionChanges.map(([option, value]) => ({
        scenario: partial ? "installation recovery preserves" : "preserves",
        partial,
        option,
        value,
      })),
    ),
  )(
    "$scenario changed Claude $option with partial=$partial",
    async ({ partial, option, value }) => {
      const { listing, registration, options } = claudeFixture(false, partial);
      expect(await connect("--client", "claude-code")).toBe(partial ? 1 : 0);
      const previous = partial ? {} : JSON.parse(readFileSync(options, "utf8"));
      writeFileSync(options, JSON.stringify({ ...previous, [option]: value }));
      const record = partial
        ? join(home, ".brain", "pending-claude-code-install.json")
        : ownership;
      const paths = [listing, registration, options, record];
      const before = paths.map((path) => readFileSync(path, "utf8"));
      expect(await remove()).toBe(EXIT_CODE.FAILURE);
      expect(paths.map((path) => readFileSync(path, "utf8"))).toEqual(before);
      expect(revocations()).toBe(0);
    },
  );

  it("preserves the unreadable Claude install and its artifacts", async () => {
    const { listing, registration, options } = claudeFixture();
    expect(await connect("--client", "claude-code")).toBe(0);
    const paths = [listing, registration, options, ownership];
    const before = paths.map((path) => readFileSync(path, "utf8"));
    vi.stubEnv("FIXTURE_CLAUDE_UNREADABLE", "1");
    expect(await remove()).toBe(1);
    expect(paths.map((path) => readFileSync(path, "utf8"))).toEqual(before);
    expect(revocations()).toBe(0);
  });

  it.each(["unmanaged Claude server", "managed Codex profile", "keep-key"])(
    "removes Claude while preserving a handoff credential with %s",
    async (reason) => {
      const { listing } = claudeFixture();
      const args = ["--client", "claude-code"];
      if (reason === "managed Codex profile") args.push("--client", "codex");
      expect(await connect(...args)).toBe(0);
      if (reason === "unmanaged Claude server") {
        writeFileSync(
          join(home, ".claude.json"),
          JSON.stringify({
            mcpServers: { secondary: { headers: { Authorization: `Bearer ${key}` } } },
          }),
        );
      }
      expect(
        await remove(
          "--client",
          "claude-code",
          ...(reason === "keep-key" ? ["--keep-key"] : []),
        ),
      ).toBe(0);
      expect(JSON.parse(readFileSync(listing, "utf8"))).toEqual([]);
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
    expect(await remove()).toBe(EXIT_CODE.FAILURE);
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
    expect(await remove("--client", "cursor")).toBe(EXIT_CODE.FAILURE);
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

  it("removes Brain from every app after the key was revoked in the dashboard", async () => {
    mkdirSync(dirname(cursor), { recursive: true });
    mergeServer(file(cursor), "other", OURS_LOCAL);
    expect(await connect("--client", "cursor", "--client", "codex")).toBe(0);
    expect(cursorServer()).toBeDefined();
    expect(codexServer()).toBe("found");
    expect(existsSync(guide())).toBe(true);

    // The gateway acknowledges a self-revoke of an already-revoked computer
    // key with 204, so a key revoked in the dashboard is answered like a live one.
    expect(await remove()).toBe(0);
    expect(revocations()).toBe(1);
    expect(cursorServer()).toBeUndefined();
    expect(readServer(file(cursor), "other")).toEqual(OURS_LOCAL);
    expect(codexServer()).toBe("none");
    expect(existsSync(guide())).toBe(false);
    expect(existsSync(join(agentSkillsDir(), "brain-memory"))).toBe(false);
    expect(JSON.parse(readFileSync(ownership, "utf8"))).toEqual([]);

    expect(await remove()).toBe(0);
    expect(revocations()).toBe(1);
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
