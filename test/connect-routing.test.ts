import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installForConnect,
  installInstructions,
  installSkills,
} from "../src/clients/index.js";
import { type ConnectOptions, connect } from "../src/commands/connect.js";

vi.mock("../src/clients/index.js", async (importOriginal) => {
  const clients = await importOriginal<typeof import("../src/clients/index.js")>();
  return {
    ...clients,
    installForConnect: vi.fn<typeof clients.installForConnect>((client) => ({
      client,
      status: "configured",
      detail: "fixture installed",
    })),
    installSkills: vi.fn<typeof clients.installSkills>(() => []),
    installInstructions: vi.fn<typeof clients.installInstructions>((path) => ({
      path,
      status: "installed",
      detail: "fixture instructions installed",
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

function browserGrant(claim: Record<string, unknown> = {}, status = "approved") {
  const fetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const path = new URL(input).pathname;
    switch (path) {
      case BEGIN:
        expect(JSON.parse(String(init?.body)).clients).toEqual(OPTIONS.clients);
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
        return Response.json({ namespace: "fixture", ...identity });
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

  beforeEach(() => {
    vi.clearAllMocks();
    home = mkdtempSync(join(tmpdir(), "connect-routing-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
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
    expect(output).toContain("fixture / approved");
    expect(output).not.toContain(API_KEY);

    vi.mocked(installForConnect).mockClear();
    browserGrant({ space: "other" });
    expect(await connect(OPTIONS)).toBe(0);
    expectRoute(remoteRoute("other"));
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
    },
  );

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
  });
});
