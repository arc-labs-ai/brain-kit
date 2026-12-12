import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ConnectOptions, connect } from "../src/commands/connect.js";

const OPTIONS: ConnectOptions = {
  backendUrl: "https://gateway.example.test",
  mcpUrl: undefined,
  selfHost: false,
  clients: ["cursor", "claude-desktop"],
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
const FOLDER_WARNING =
  "project-folder routing is unavailable in this app; no fixed space was configured";
const IDENTITY_WARNING = "the identity response supplied no usable space selector";
const OVERRIDE_WARNING = "space resolution was skipped because --namespace was supplied";
const SIBLING = { command: "fixture-sibling" };

function browserGrant(routing: { space?: string | null }): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const path = new URL(input).pathname;
      switch (path) {
        case BEGIN:
          return Response.json(
            {
              session_id: SESSION_ID,
              session_secret: "fixture-session-secret",
              user_code: "WXYZ-2345",
              approve_url: "https://dashboard.example.test/approve",
              expires_in: 300,
              expires_at: new Date(Date.now() + 300_000).toISOString(),
            },
            { status: 201, headers: { Location: `${BEGIN}/${SESSION_ID}` } },
          );
        case `${BEGIN}/${SESSION_ID}/stream`:
          return new Response("event: approved\ndata: {}\n\n", {
            headers: { "content-type": "text/event-stream" },
          });
        case `${BEGIN}/${SESSION_ID}/claim`:
          return Response.json({
            id: "key-fixture",
            api_key: API_KEY,
            namespace: "fixture",
            backend_url: BACKEND_URL,
            mcp_url: MCP_URL,
            ...routing,
          });
        default:
          throw new Error(`Unexpected fixture request: ${path}`);
      }
    }),
  );
}

function directIdentity(identity: { space?: string; space_id?: string }) {
  const whoami = vi.fn(() => Response.json({ namespace: "fixture", ...identity }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const path = new URL(input).pathname;
      switch (path) {
        case "/v1/connect/config":
          return Response.json({ backend_url: BACKEND_URL, mcp_url: MCP_URL });
        case "/v1/whoami":
          return whoami();
        default:
          throw new Error(`Unexpected fixture request: ${path}`);
      }
    }),
  );
  return whoami;
}

function seed(path: string, brain: object): string {
  mkdirSync(dirname(path), { recursive: true });
  const text = `${JSON.stringify({ mcpServers: { brain, sibling: SIBLING } }, null, 2)}\n`;
  writeFileSync(path, text);
  return text;
}

function servers(path: string): { brain: object; sibling: object } {
  return JSON.parse(readFileSync(path, "utf8")).mcpServers;
}

describe("connect app routing", () => {
  let home: string;
  let cursor: string;
  let desktop: string;
  let output: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "connect-routing-"));
    const appData = join(home, "app-data");
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("XDG_CONFIG_HOME", appData);
    vi.stubEnv("APPDATA", appData);
    const support =
      process.platform === "darwin"
        ? join(home, "Library", "Application Support")
        : appData;
    cursor = join(home, ".cursor", "mcp.json");
    desktop = join(support, "Claude", "claude_desktop_config.json");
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

  function seedFixedEntries() {
    return {
      cursor: seed(cursor, {
        url: MCP_URL,
        headers: { "X-Brain-Space": "stale" },
      }),
      desktop: seed(desktop, {
        command: "npx",
        env: { BRAIN_SPACE: "stale" },
      }),
    };
  }

  function expectDesktop(space?: string) {
    expect(servers(desktop).brain).toEqual({
      command: "npx",
      args: ["-y", expect.any(String), "--stdio"],
      env: {
        BRAIN_MCP_BACKEND_URL: BACKEND_URL,
        BRAIN_MCP_API_KEY: API_KEY,
        ...(space === undefined ? {} : { BRAIN_SPACE: space }),
      },
    });
  }

  function expectCursor(space?: string) {
    expect(servers(cursor).brain).toEqual({
      url: MCP_URL,
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        ...(space === undefined ? {} : { "X-Brain-Space": space }),
      },
    });
  }

  it.each([
    { label: "omitted", claim: {} },
    { label: "whitespace-only", claim: { space: " \t " } },
  ])("refuses a claim with $label space before app writes", async ({ claim }) => {
    const before = seedFixedEntries();
    browserGrant(claim);

    expect(await connect(OPTIONS)).toBe(1);
    expect(output).toContain('missing "space"');
    expect(readFileSync(cursor, "utf8")).toBe(before.cursor);
    expect(readFileSync(desktop, "utf8")).toBe(before.desktop);
    const config = JSON.parse(
      readFileSync(join(home, ".brain", "cli-config.json"), "utf8"),
    );
    expect(config.machine_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it("clears fixed selectors and warns for each configured app on a folder grant", async () => {
    seedFixedEntries();
    browserGrant({ space: null });

    expect(await connect(OPTIONS)).toBe(0);
    expectCursor();
    expectDesktop();
    expect(servers(cursor).sibling).toEqual(SIBLING);
    expect(servers(desktop).sibling).toEqual(SIBLING);
    expect(output.split("\n").filter((line) => line.includes(FOLDER_WARNING))).toEqual([
      expect.stringMatching(/^ +! Cursor +project-folder/),
      expect.stringMatching(/^ +! Claude Desktop +project-folder/),
    ]);
  });

  it("writes the approved space and credentials using each app's transport", async () => {
    seedFixedEntries();
    browserGrant({ space: "approved" });

    expect(await connect(OPTIONS)).toBe(0);
    expectCursor("approved");
    expectDesktop("approved");
    expect(servers(cursor).sibling).toEqual(SIBLING);
    expect(servers(desktop).sibling).toEqual(SIBLING);
    expect(output).toContain("fixture / approved");
    expect(output).not.toContain(FOLDER_WARNING);
    expect(output).not.toContain(API_KEY);
  });

  it("passes the fixed selector to an explicitly self-hosted server", async () => {
    seedFixedEntries();
    browserGrant({ space: "approved" });

    expect(await connect({ ...OPTIONS, selfHost: true })).toBe(0);
    expectDesktop("approved");
    expect(servers(cursor).brain).toEqual(servers(desktop).brain);
  });

  it("uses the identity space, pins a slugless space by its id, and skips whoami on override", async () => {
    seedFixedEntries();
    const options = { ...OPTIONS, apiKey: API_KEY };
    const withSlug = directIdentity({ space: "approved" });

    expect(await connect(options)).toBe(0);
    expect(withSlug).toHaveBeenCalledTimes(1);
    expectCursor("approved");
    expectDesktop("approved");
    expect(output).toContain("fixture / approved");
    expect(output).not.toContain(IDENTITY_WARNING);

    output = "";
    const spaceId = "018f23b9-5b80-7000-8000-000000000001";
    const unnamed = directIdentity({ space_id: spaceId, space: spaceId });
    expect(await connect(options)).toBe(0);
    expect(unnamed).toHaveBeenCalledTimes(1);
    expectCursor(spaceId);
    expectDesktop(spaceId);
    expect(output).not.toContain(IDENTITY_WARNING);
    expect(output).not.toContain(OVERRIDE_WARNING);
    expect(output).not.toContain(FOLDER_WARNING);

    output = "";
    seedFixedEntries();
    const overridden = directIdentity({ space: "ignored" });
    expect(await connect({ ...options, namespace: "override" })).toBe(0);
    expect(overridden).not.toHaveBeenCalled();
    expectCursor();
    expectDesktop();
    expect(output).toContain(OVERRIDE_WARNING);
    expect(output).not.toContain(IDENTITY_WARNING);
    expect(output).not.toContain(FOLDER_WARNING);
  });

  it("trims outer whitespace from the whoami space slug", async () => {
    seedFixedEntries();
    directIdentity({ space: "  approved  " });

    expect(await connect({ ...OPTIONS, apiKey: API_KEY })).toBe(0);
    expectCursor("approved");
    expectDesktop("approved");
  });

  it("clears stale selectors for a whitespace-only whoami slug", async () => {
    seedFixedEntries();
    directIdentity({ space: " \t " });

    expect(await connect({ ...OPTIONS, apiKey: API_KEY })).toBe(0);
    expectCursor();
    expectDesktop();
    expect(output).toContain(IDENTITY_WARNING);
  });

  it("reports a blocked Cursor config and still configures Claude Desktop", async () => {
    const obstruction = dirname(cursor);
    writeFileSync(obstruction, "fixture obstruction");
    browserGrant({ space: "approved" });

    expect(await connect(OPTIONS)).toBe(1);
    expect(output).toMatch(/^ +[✗x] Cursor +\S/m);
    expect(output).toContain("1 of 2 clients could not be configured.");
    expect(readFileSync(obstruction, "utf8")).toBe("fixture obstruction");
    expectDesktop("approved");
  });
});
