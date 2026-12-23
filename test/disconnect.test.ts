/**
 * Removal, and the line it must not cross.
 *
 * `disconnect` deletes things out of files that belong to the user. Every test
 * here is about the same question: can it tell what it wrote from what it
 * found? The failure these guard against is not "it left something behind" —
 * that is visible and annoying. It is "it deleted somebody's unrelated server
 * called `brain`", which is invisible and permanent.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { type DisconnectOptions, disconnect } from "../src/commands/disconnect.js";
import { PACKAGE_VERSION } from "../src/version.js";

const BRAIN_CLIENT = `brain-cli/${PACKAGE_VERSION}`;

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

describe("revoking the key before cleaning up", () => {
  const BACKEND = "https://gateway.example.test";
  let home: string;
  let cursor: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "brain-disconnect-revoke-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    mkdirSync(join(home, ".cursor"), { recursive: true });
    cursor = join(home, ".cursor", "mcp.json");
    writeFileSync(cursor, JSON.stringify({ mcpServers: { [SERVER_NAME]: OURS_REMOTE } }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function hasServer(): boolean {
    return readServer({ path: cursor, key: "mcpServers" }, SERVER_NAME) !== undefined;
  }

  function options(overrides: Partial<DisconnectOptions>): DisconnectOptions {
    return {
      clients: ["cursor"],
      keepSkills: true,
      dryRun: false,
      apiKey: undefined,
      backendUrl: BACKEND,
      keepKey: false,
      ...overrides,
    };
  }

  /** A server answering every revoke with `status`, noting the config at the time. */
  function server(status: number) {
    const serverAtCall: boolean[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      serverAtCall.push(hasServer());
      return status === 204
        ? new Response(null, { status })
        : Response.json(
            { code: "fixture", detail: "fixture refusal" },
            { status, headers: { "content-type": "application/problem+json" } },
          );
    });
    return { fetch, serverAtCall };
  }

  it("revokes_then_cleans", async () => {
    const { fetch, serverAtCall } = server(204);
    expect(await disconnect(options({ fetch }))).toBe(0);

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe(`${BACKEND}/v1/connect/keys/self`);
    expect(init?.method).toBe("DELETE");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer brain_abc123");
    expect(headers.get("x-brain-client")).toBe(BRAIN_CLIENT);
    // The acknowledgement came while the config still held the key.
    expect(serverAtCall).toEqual([true]);
    expect(hasServer()).toBe(false);
  });

  it.each([
    [503, "an outage"],
    [403, "a key that is not a computer key"],
    [401, "a key this Brain does not know"],
  ])("removes nothing when the revocation answers %i (%s)", async (status) => {
    const { fetch } = server(status);
    const before = readFileSync(cursor, "utf8");
    expect(await disconnect(options({ fetch }))).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(readFileSync(cursor, "utf8")).toBe(before);
  });

  it("removes nothing when it cannot tell which Brain issued the key", async () => {
    const { fetch } = server(204);
    expect(await disconnect(options({ fetch, backendUrl: undefined }))).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(hasServer()).toBe(true);
  });

  it("takes the backend from a local server entry", async () => {
    writeFileSync(
      cursor,
      JSON.stringify({
        mcpServers: {
          [SERVER_NAME]: {
            ...OURS_LOCAL,
            env: { ...OURS_LOCAL.env, BRAIN_MCP_BACKEND_URL: `${BACKEND}/` },
          },
        },
      }),
    );
    const { fetch } = server(204);
    expect(await disconnect(options({ fetch, backendUrl: undefined }))).toBe(0);
    expect(String(fetch.mock.calls[0]?.[0])).toBe(`${BACKEND}/v1/connect/keys/self`);
    expect(hasServer()).toBe(false);
  });

  it("revokes the named key instead of the one it found", async () => {
    const { fetch } = server(204);
    expect(await disconnect(options({ fetch, apiKey: "brain_named" }))).toBe(0);
    const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer brain_named");
  });

  it("sends nothing and changes nothing on a dry run", async () => {
    const { fetch } = server(204);
    expect(await disconnect(options({ fetch, dryRun: true }))).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(hasServer()).toBe(true);
  });

  it("leaves the key working with --keep-key", async () => {
    const { fetch } = server(204);
    expect(await disconnect(options({ fetch, keepKey: true }))).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(hasServer()).toBe(false);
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

  function codexOptions(overrides: Partial<DisconnectOptions>): DisconnectOptions {
    return {
      clients: ["codex"],
      keepSkills: true,
      dryRun: false,
      apiKey: undefined,
      backendUrl: "https://gateway.example.test",
      keepKey: false,
      ...overrides,
    };
  }

  it("revokes a Codex-only key before removing anything", async () => {
    writeFileSync(config, REMOTE_TOML);
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json(
        { code: "fixture", detail: "fixture outage" },
        { status: 503, headers: { "content-type": "application/problem+json" } },
      ),
    );
    expect(await disconnect(codexOptions({ fetch }))).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer brain_codex1");
    expect(readFileSync(config, "utf8")).toBe(REMOTE_TOML);
  });

  it("refuses when the key it can see cannot be read", async () => {
    const source =
      '[mcp_servers.brain]\nurl = "http://h/mcp"\nbearer_token_env_var = "BRAIN_CODEX_KEY"\n';
    writeFileSync(config, source);
    const fetch = vi.fn<typeof globalThis.fetch>();
    expect(await disconnect(codexOptions({ fetch }))).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(readFileSync(config, "utf8")).toBe(source);
  });
});
