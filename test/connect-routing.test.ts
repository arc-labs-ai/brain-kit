import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/bin.js";
import {
  agentSkillsDir,
  appSupport,
  copilotSkillsDir,
  installForConnect,
  installInstructions,
  installSkills,
} from "../src/clients/index.js";
import { identity } from "../src/clients/install-ownership.js";
import * as installers from "../src/clients/install.js";
import { type ConnectOptions, connect } from "../src/commands/connect.js";

vi.mock("../src/clients/index.js", async (importOriginal) => {
  const clients = await importOriginal<typeof import("../src/clients/index.js")>();
  return {
    ...clients,
    marketplaceState: vi.fn<typeof clients.marketplaceState>(() => ({ kind: "absent" })),
    installForConnect: vi.fn<typeof clients.installForConnect>((client) => ({
      client,
      status: "configured",
      detail: "fixture installed",
    })),
    installSkills: vi.fn<typeof clients.installSkills>(() => []),
    installInstructions: vi.fn<typeof clients.installInstructions>((path) => ({
      path,
      status: "skipped",
      detail: "fixture instructions unchanged",
    })),
  };
});

const OPTIONS: ConnectOptions = {
  backendUrl: "https://gateway.example.test",
  mcpUrl: undefined,
  selfHost: false,
  clients: ["claude-code", "codex"],
  dryRun: false,
  noBrowser: true,
  apiKey: undefined,
  namespace: undefined,
  machine: "fixture machine",
};
const SPACE_ID = "018f23b9-5b80-7000-8000-000000000001";
const OTHER_SPACE_ID = "018f23b9-5b80-7000-8000-000000000002";
const API_KEY = "brain_fixture_routing_key";
const BACKEND_URL = "https://api.example.test";
const MCP_URL = "https://mcp.example.test/mcp";
const BEGIN = "/v1/connect/sessions";
const SESSION_ID = "0123456789abcdef0123456789abcdef";
const SESSION = `${BEGIN}/${SESSION_ID}`;
const GRANT = {
  id: "key-fixture",
  api_key: API_KEY,
  namespace: "fixture",
  space: "approved",
  backend_url: BACKEND_URL,
  mcp_url: MCP_URL,
};

function browserGrant(
  claim: Record<string, unknown> = {},
  status = "approved",
  clients = OPTIONS.clients,
  workspace: Record<string, unknown> = {},
) {
  const fetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const path = new URL(input).pathname;
    switch (path) {
      case BEGIN:
        expect(JSON.parse(String(init?.body)).clients).toEqual(clients);
        return Response.json({
          session_id: SESSION_ID,
          session_secret: "fixture-session-secret",
          user_code: "WXYZ-2345",
          approve_url: "https://dashboard.example.test/approve",
          expires_at: new Date(Date.now() + 300_000).toISOString(),
        });
      case `${SESSION}/stream`:
        return new Response(`event: ${status}\ndata: {}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      case `${SESSION}/claim`:
        return Response.json({ ...GRANT, ...claim });
      case "/v1/whoami":
        expect(new URL(input).origin).toBe(OPTIONS.backendUrl);
        expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${API_KEY}`);
        return Response.json({
          namespace: "fixture",
          space: "approved",
          space_id: SPACE_ID,
          ...workspace,
        });
      case SESSION:
        return new Response(null, { status: 204 });
      default:
        throw new Error(`Unexpected fixture request: ${path}`);
    }
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function directIdentity(
  identity: Record<string, unknown>,
  config = { backend_url: BACKEND_URL, mcp_url: MCP_URL },
) {
  const fetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const path = new URL(input).pathname;
    switch (path) {
      case "/v1/connect/config":
        return Response.json(config);
      case "/v1/whoami":
        expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${API_KEY}`);
        return Response.json({ namespace: "fixture", space_id: SPACE_ID, ...identity });
      default:
        throw new Error(`Unexpected fixture request: ${path}`);
    }
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function expectNoInstall() {
  expect(installForConnect).not.toHaveBeenCalled();
  expect(installInstructions).not.toHaveBeenCalled();
  expect(installSkills).not.toHaveBeenCalled();
}

function expectRoute(spec: object, times = 1) {
  expect(
    vi
      .mocked(installForConnect)
      .mock.calls.map(([client, route, dryRun]) => [client.id, route, dryRun]),
  ).toEqual(
    Array.from({ length: times }, () =>
      OPTIONS.clients.map((id) => [id, spec, false]),
    ).flat(),
  );
}

function remoteRoute(space: string, url = MCP_URL) {
  return {
    transport: "http",
    name: "brain",
    url,
    apiKey: API_KEY,
    backendUrl: BACKEND_URL,
    space,
  };
}

describe("connect app routing", () => {
  let home: string;
  let output: string;

  function ownershipPath() {
    return join(home, ".brain", "install-ownership.json");
  }

  function expectRecordedWorkspace(origin: "handoff" | "supplied", spaceId = SPACE_ID) {
    expect(JSON.parse(readFileSync(ownershipPath(), "utf8"))).toEqual(
      OPTIONS.clients.map((client) =>
        expect.objectContaining({
          client,
          namespace: "fixture",
          spaceId,
          origin,
        }),
      ),
    );
  }

  beforeEach(() => {
    let pluginFingerprint: string | undefined;
    const nativeIdentity = installers.serverIdentity;
    const nativeObservation = installers.observeInstall;
    vi.spyOn(installers, "serverIdentity").mockImplementation((client) =>
      client.writer.kind === "plugin" ? pluginFingerprint : nativeIdentity(client),
    );
    vi.spyOn(installers, "observeInstall").mockImplementation((client, intent) =>
      client.writer.kind === "plugin"
        ? { server: pluginFingerprint ?? null }
        : nativeObservation(client, intent),
    );
    vi.mocked(installForConnect)
      .mockReset()
      .mockImplementation((client, spec, dryRun, checkpoint) => {
        if (client.writer.kind !== "plugin" || dryRun) {
          return installers.installForConnect(client, spec, dryRun, checkpoint);
        }
        const next = identity(spec);
        if (!checkpoint) throw new Error("Missing Claude install checkpoint");
        checkpoint({
          stage: "Claude workspace options",
          before: pluginFingerprint ?? null,
          after: next,
          bootstrap: null,
          marketplace: null,
        });
        pluginFingerprint = next;
        return { client, status: "configured", detail: "fixture installed" };
      });
    vi.mocked(installSkills).mockClear();
    vi.mocked(installInstructions).mockClear();
    home = mkdtempSync(join(tmpdir(), "connect-routing-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, ".claude"));
    vi.stubEnv("CODEX_HOME", join(home, ".codex"));
    vi.stubEnv("COPILOT_HOME", join(home, ".copilot"));
    vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
    vi.stubEnv("APPDATA", join(home, "AppData"));
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "codex"),
      '#!/bin/sh\n[ "$1" = --version ] || exit 1\necho "codex-cli 0.100.0"\n',
      {
        mode: 0o700,
      },
    );
    writeFileSync(
      join(bin, "claude"),
      '#!/bin/sh\n[ "$1" = --version ] || exit 1\necho "fixture Claude Code"\n',
      { mode: 0o700 },
    );
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    output = "";
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      output += stripVTControlCharacters(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it.each(["denied", "expired"])(
    "stops a %s session before claim or installation",
    async (status) => {
      const fetch = browserGrant({}, status);
      expect(await connect(OPTIONS)).toBe(1);
      expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
        BEGIN,
        `${SESSION}/stream`,
      ]);
      expectNoInstall();
    },
  );

  it.each([
    { field: "space", value: undefined },
    { field: "space", value: null },
    { field: "space", value: " \t " },
    { field: "namespace", value: " " },
    { field: "api_key", value: "bad\ncredential" },
    { field: "backend_url", value: undefined },
    { field: "backend_url", value: "file:///backend" },
    { field: "mcp_url", value: 123 },
    { field: "mcp_url", value: "https://user:password@fixture.test/mcp" },
  ])(
    "refuses malformed $field ($value) before installation",
    async ({ field, value }) => {
      browserGrant({ [field]: value });
      expect(await connect(OPTIONS)).toBe(1);
      expect(output).toContain(`"${field}"`);
      expectNoInstall();
    },
  );

  it("passes the same workspace on reruns and switches only after a new approval", async () => {
    browserGrant();
    for (let run = 0; run < 2; run++) expect(await connect(OPTIONS)).toBe(0);
    expectRoute(remoteRoute("approved"), 2);
    expectRecordedWorkspace("handoff");
    expect(output).toContain("fixture / approved");
    expect(output).not.toContain(API_KEY);

    vi.mocked(installForConnect).mockClear();
    browserGrant({ space: "other" }, "approved", OPTIONS.clients, {
      space: "other",
      space_id: OTHER_SPACE_ID,
    });
    expect(await connect(OPTIONS)).toBe(0);
    expectRoute(remoteRoute("other"));
    expectRecordedWorkspace("handoff", OTHER_SPACE_ID);
  });

  it.each([false, true])(
    "passes the same stdio route to both clients (selfHost=%s)",
    async (selfHost) => {
      browserGrant(selfHost ? {} : { mcp_url: null });
      expect(await connect({ ...OPTIONS, selfHost })).toBe(0);
      expectRoute({
        transport: "stdio",
        name: "brain",
        command: "npx",
        args: ["-y", expect.any(String), "--stdio"],
        env: {
          BRAIN_MCP_BACKEND_URL: BACKEND_URL,
          BRAIN_MCP_API_KEY: API_KEY,
          BRAIN_SPACE: "approved",
        },
      });
    },
  );

  it.each(["  approved  ", "018f23b9-5b80-7000-8000-000000000001"])(
    "routes a validated supplied key to its exact identity space %s",
    async (space) => {
      const fetch = directIdentity({ space });
      expect(await connect({ ...OPTIONS, apiKey: API_KEY, namespace: "fixture" })).toBe(
        0,
      );
      expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
        "/v1/connect/config",
        "/v1/whoami",
      ]);
      expectRoute(remoteRoute(space.trim()));
      expectRecordedWorkspace("supplied");
    },
  );

  it("preserves an approved ID selector when the issuer also names a slug", async () => {
    browserGrant({ space: SPACE_ID }, "approved", OPTIONS.clients, { space: "approved" });
    expect(await connect(OPTIONS)).toBe(0);
    expectRoute(remoteRoute(SPACE_ID));
    expectRecordedWorkspace("handoff");
  });

  it.each([
    ["missing immutable ID", { space_id: undefined }],
    ["wrong namespace", { namespace: "other" }],
    ["wrong space", { space: "other" }],
  ])("refuses a handoff with %s before client mutation", async (_label, workspace) => {
    const fetch = browserGrant({}, "approved", OPTIONS.clients, workspace);
    expect(await connect(OPTIONS)).toBe(1);
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      BEGIN,
      `${SESSION}/stream`,
      `${SESSION}/claim`,
      "/v1/whoami",
    ]);
    expect(output).toContain("Could not verify the approved workspace.");
    expectNoInstall();
    expect(existsSync(ownershipPath())).toBe(false);
  });

  it("refuses a supplied key without an immutable ID before client mutation", async () => {
    directIdentity({ space: "approved", space_id: undefined });
    expect(await connect({ ...OPTIONS, apiKey: API_KEY })).toBe(1);
    expect(output).toContain("resolved to no immutable space ID");
    expectNoInstall();
    expect(existsSync(join(home, ".brain"))).toBe(false);
  });

  it("validates a supplied key on dry-run without writing ownership or machine identity", async () => {
    const fetch = directIdentity({ space: "approved" });
    expect(await connect({ ...OPTIONS, apiKey: API_KEY, dryRun: true })).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(installForConnect).toHaveBeenCalledWith(
      expect.anything(),
      remoteRoute("approved"),
      true,
    );
    expect(existsSync(join(home, ".brain"))).toBe(false);
  });

  it("refuses a supplied key with a mismatched namespace", async () => {
    const fetch = directIdentity({ space: "approved" });
    expect(await connect({ ...OPTIONS, apiKey: API_KEY, namespace: "other" })).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(output).toContain("different namespace");
    expectNoInstall();
  });

  it("refuses a supplied key without a usable space", async () => {
    directIdentity({ space: " \t " });
    expect(await connect({ ...OPTIONS, apiKey: API_KEY })).toBe(1);
    expect(output).toContain("resolved to no space");
    expectNoInstall();
  });

  it("refuses a supplied key when the deployment advertises an invalid endpoint", async () => {
    const fetch = directIdentity(
      { space: "approved" },
      { backend_url: BACKEND_URL, mcp_url: "file:///mcp" },
    );
    expect(await connect({ ...OPTIONS, apiKey: API_KEY })).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(output).toContain('"mcp_url"');
    expectNoInstall();
  });

  it("reports a failed installer while still sending the same route to the other client", async () => {
    vi.mocked(installForConnect).mockImplementationOnce((client) => ({
      client,
      status: "failed",
      detail: "fixture obstruction",
    }));
    browserGrant();
    expect(await connect(OPTIONS)).toBe(1);
    expectRoute(remoteRoute("approved"));
    expect(output).toContain("1 of 2 clients could not be configured.");
    expect(JSON.parse(readFileSync(ownershipPath(), "utf8"))).toEqual([
      expect.objectContaining({ client: "codex", spaceId: SPACE_ID }),
    ]);
  });

  it("fails connect when Codex readback differs from the planned server", async () => {
    vi.mocked(installForConnect).mockImplementation((client, spec, dryRun) => {
      if (spec.transport !== "http") throw new Error("Expected an HTTP fixture route");
      return installers.installForConnect(client, { ...spec, space: "other" }, dryRun);
    });
    browserGrant({}, "approved", ["codex"]);
    expect(await connect({ ...OPTIONS, clients: ["codex"] })).toBe(1);
    expect(output).toContain("The native entry changed. Preserved the installation.");
    expect(JSON.parse(readFileSync(ownershipPath(), "utf8"))).toEqual([]);
    expect(readFileSync(join(home, ".codex", "config.toml"), "utf8")).toMatch(
      /X-Brain-Space.*= "other"/,
    );
  });

  it.each(["skills", "instructions"])(
    "fails the CLI for blocked Codex %s and keeps VS Code installed",
    async (piece) => {
      vi.mocked(installers.serverIdentity).mockRestore();
      vi.mocked(installers.observeInstall).mockRestore();
      const clients = await vi.importActual<typeof import("../src/clients/index.js")>(
        "../src/clients/index.js",
      );
      vi.mocked(installForConnect).mockImplementation(clients.installForConnect);
      vi.mocked(installSkills).mockImplementation(clients.installSkills);
      vi.mocked(installInstructions).mockImplementation(clients.installInstructions);

      vi.stubEnv("BRAIN_MCP_API_KEY", undefined);
      if (piece === "skills") {
        mkdirSync(join(home, ".agents"));
        writeFileSync(agentSkillsDir(), "blocked");
      } else {
        mkdirSync(join(home, ".codex", "AGENTS.md"), { recursive: true });
      }

      const fetch = browserGrant({}, "approved", ["codex", "vscode"]);
      expect(
        await main(
          [
            "connect",
            "--backend",
            OPTIONS.backendUrl,
            "--no-browser",
            "--client",
            "codex",
            "--client",
            "vscode",
          ],
          "fixture",
        ),
      ).toBe(1);
      expect(output).toMatch(new RegExp(`✗\\s+Codex CLI — ${piece}`));
      expect(output).not.toMatch(/✓\s+Codex CLI\s+installed/);
      expect(output).toMatch(/✓\s+VS Code\s+installed/);
      expect(output).toContain("1 of 2 clients could not be configured.");
      const report = fetch.mock.calls.find(([, init]) => init?.method === "PATCH");
      expect(JSON.parse(String(report?.[1]?.body))).toEqual({
        apps: { configured: ["vscode"], failed: ["codex"] },
      });
      const config = join(appSupport(), "Code", "User", "mcp.json");
      expect(JSON.parse(readFileSync(config, "utf8"))).toMatchObject({
        servers: { brain: { url: MCP_URL } },
      });
      expect(
        readFileSync(join(copilotSkillsDir(), "brain-memory", "SKILL.md"), "utf8"),
      ).toContain("name: brain-memory");
    },
  );
});
