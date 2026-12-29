import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getStaticTOMLValue, parseTOML } from "toml-eslint-parser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeCodexConfig } from "../src/clients/codex-config.js";
import {
  SERVER_NAME,
  appSupport,
  installForConnect,
  readServer,
} from "../src/clients/index.js";
import { installForConnect as persistConnect } from "../src/clients/install.js";
import { type ConnectOptions, connect } from "../src/commands/connect.js";
import { item } from "../src/ui.js";
import { PACKAGE_VERSION } from "../src/version.js";

const BRAIN_CLIENT = `brain-cli/${PACKAGE_VERSION}`;

vi.mock("../src/clients/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/clients/index.js")>()),
  installForConnect: vi.fn(),
  skillDirs: () => [],
}));

vi.mock("../src/ui.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/ui.js")>()),
  item: vi.fn(),
}));

const BEGIN = "/v1/connect/sessions";
const SESSION_PATH = `${BEGIN}/session-fixture`;
const SECRET = "fixture-session-secret";
const OPTIONS: ConnectOptions = {
  backendUrl: "https://gateway.example.test",
  mcpUrl: undefined,
  selfHost: false,
  clients: ["cursor", "codex", "claude-desktop"],
  dryRun: false,
  noBrowser: true,
  apiKey: undefined,
  namespace: undefined,
  machine: "fixture machine",
};
const GRANT = {
  id: "key-fixture",
  api_key: "brain_fixture_key",
  namespace: "fixture",
  space: "personal",
  backend_url: OPTIONS.backendUrl,
  mcp_url: "https://mcp.example.test/mcp",
};
const install = vi.mocked(installForConnect);

const installNative: typeof installForConnect = (client, spec, dryRun) => {
  if (client.id === "codex" && !dryRun) {
    return { client, ...writeCodexConfig(spec) };
  }
  return persistConnect(client, spec, dryRun);
};

function reported(): Response {
  return Response.json({ status: "reported" });
}

function fixture(
  report: (init?: RequestInit) => Response | Promise<Response> = reported,
  claim: () => Response = () => Response.json(GRANT),
) {
  const atReport = vi.fn(report);
  const installsAtReport: number[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (init?.method === "PATCH") {
      installsAtReport.push(install.mock.results.length);
      return atReport(init);
    }
    if (path === BEGIN) {
      return Response.json(
        {
          session_id: "session-fixture",
          session_secret: SECRET,
          user_code: "WXYZ-2345",
          approve_url: "https://dashboard.example.test/approve",
          expires_at: new Date(Date.now() + 300_000).toISOString(),
        },
        { status: 201, headers: { Location: SESSION_PATH } },
      );
    }
    if (path === `${SESSION_PATH}/stream`) {
      return new Response("event: approved\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    }
    if (path === `${SESSION_PATH}/claim`) return claim();
    if (path === "/v1/connect/config") {
      return Response.json({ backend_url: GRANT.backend_url, mcp_url: GRANT.mcp_url });
    }
    if (path === "/v1/whoami")
      return Response.json({
        namespace: "fixture",
        space: "personal",
        space_id: "018f23b9-5b80-7000-8000-000000000001",
      });
    throw new Error(`Unexpected fixture request: ${path}`);
  });
  vi.stubGlobal("fetch", fetch);
  return { atReport, fetch, installsAtReport };
}

function assertWarning(): void {
  expect(item).toHaveBeenCalledWith(
    "warn",
    "app report",
    "Could not send installation results to Brain.",
  );
}

describe("browser connect app reports", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "brain-connect-report-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("CODEX_HOME", join(home, ".codex"));
    vi.stubEnv("APPDATA", join(home, "AppData", "Roaming"));
    vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    vi.clearAllMocks();
    install.mockImplementation(installNative);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("reports_apps_once", async () => {
    const { atReport, fetch, installsAtReport } = fixture();
    install.mockImplementation((client, spec, dryRun) => {
      if (client.id === "cursor") return installNative(client, spec, dryRun);
      return {
        client,
        status: client.id === "codex" ? "failed" : "skipped",
        detail: "fixture install",
      };
    });

    expect(await connect(OPTIONS)).toBe(1);
    expect(atReport).toHaveBeenCalledTimes(1);
    expect(installsAtReport).toEqual([3]);
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      BEGIN,
      `${SESSION_PATH}/stream`,
      `${SESSION_PATH}/claim`,
      "/v1/whoami",
      SESSION_PATH,
    ]);
    const [init] = atReport.mock.calls[0] ?? [];
    const headers = new Headers(init?.headers);
    expect(headers.get("x-connect-secret")).toBe(SECRET);
    expect(headers.has("authorization")).toBe(false);
    expect(headers.get("content-type")).toBe("application/json");
    expect(init?.redirect).toBe("error");
    expect(JSON.parse(String(init?.body))).toEqual({
      apps: { configured: ["cursor"], failed: ["codex"] },
    });
    for (const [, request] of fetch.mock.calls) {
      expect(new Headers(request?.headers).get("x-brain-client")).toBe(BRAIN_CLIENT);
    }
  });

  it("writes the approved space into each chosen app before reporting exactly those apps", async () => {
    const cursor = join(home, ".cursor", "mcp.json");
    const codex = join(home, ".codex", "config.toml");
    const desktop = join(appSupport(), "Claude", "claude_desktop_config.json");
    const seenAtReport: { cursor: unknown; codex: unknown }[] = [];
    const { atReport, fetch } = fixture(() => {
      seenAtReport.push({
        cursor: readServer({ path: cursor, key: "mcpServers" }, SERVER_NAME),
        codex: getStaticTOMLValue(parseTOML(readFileSync(codex, "utf8"))).mcp_servers
          ?.brain,
      });
      return reported();
    });

    expect(await connect({ ...OPTIONS, clients: ["cursor", "codex"] })).toBe(0);

    const begin = fetch.mock.calls.find(
      ([url]) => new URL(String(url)).pathname === BEGIN,
    );
    expect(JSON.parse(String(begin?.[1]?.body)).clients).toEqual(["cursor", "codex"]);
    const headers = {
      Authorization: `Bearer ${GRANT.api_key}`,
      "X-Brain-Space": GRANT.space,
    };
    expect(seenAtReport).toEqual([
      {
        cursor: expect.objectContaining({
          url: GRANT.mcp_url,
          headers: expect.objectContaining(headers),
        }),
        codex: expect.objectContaining({
          url: GRANT.mcp_url,
          http_headers: expect.objectContaining(headers),
        }),
      },
    ]);
    expect(existsSync(desktop)).toBe(false);
    expect(atReport).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(atReport.mock.calls[0]?.[0]?.body))).toEqual({
      apps: { configured: ["cursor", "codex"], failed: [] },
    });
  });

  it("report_after_window_ignored", async () => {
    const { atReport } = fixture(() => new Response(null, { status: 401 }));
    expect(await connect(OPTIONS)).toBe(0);
    expect(install).toHaveBeenCalledTimes(3);
    expect(atReport).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(atReport.mock.calls[0]?.[0]?.body))).toEqual({
      apps: { configured: ["cursor", "codex", "claude-desktop"], failed: [] },
    });
    expect(item).not.toHaveBeenCalledWith("warn", "app report", expect.any(String));
  });

  it("reports an unpersisted adapter success as failed", async () => {
    const { atReport } = fixture();
    install.mockImplementation((client) => ({
      client,
      status: "configured",
      detail: "fixture install without native state",
    }));

    expect(await connect({ ...OPTIONS, clients: ["cursor"] })).toBe(1);
    expect(atReport).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(atReport.mock.calls[0]?.[0]?.body))).toEqual({
      apps: { configured: [], failed: ["cursor"] },
    });
  });

  it("reports empty arrays when every installation is skipped", async () => {
    const { atReport } = fixture();
    install.mockImplementation((client) => ({
      client,
      status: "skipped",
      detail: "fixture skip",
    }));
    expect(await connect(OPTIONS)).toBe(0);
    expect(atReport).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(atReport.mock.calls[0]?.[0]?.body))).toEqual({
      apps: { configured: [], failed: [] },
    });
  });

  it("opens no session on a dry run and previews the announced endpoint", async () => {
    const { atReport, fetch } = fixture();
    expect(await connect({ ...OPTIONS, dryRun: true })).toBe(0);
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      "/v1/connect/config",
    ]);
    expect(install).toHaveBeenCalledTimes(3);
    expect(install).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ transport: "http", url: GRANT.mcp_url }),
      true,
    );
    expect(atReport).not.toHaveBeenCalled();
  });

  it("attributes direct-key requests and does not report without a session", async () => {
    const { atReport, fetch } = fixture();
    expect(await connect({ ...OPTIONS, apiKey: GRANT.api_key })).toBe(0);
    expect(install).toHaveBeenCalledTimes(3);
    expect(atReport).not.toHaveBeenCalled();
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      "/v1/connect/config",
      "/v1/whoami",
    ]);
    for (const [, init] of fetch.mock.calls) {
      expect(new Headers(init?.headers).get("x-brain-client")).toBe(BRAIN_CLIENT);
    }
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get("authorization")).toBe(
      `Bearer ${GRANT.api_key}`,
    );
  });

  it.each([
    ["refused", () => new Response(null, { status: 409 })],
    ["malformed", () => Response.json({ ...GRANT, id: "" })],
  ])("does not install or report when the claim is %s", async (_case, claim) => {
    const { atReport } = fixture(reported, claim);
    expect(await connect(OPTIONS)).toBe(1);
    expect(install).not.toHaveBeenCalled();
    expect(atReport).not.toHaveBeenCalled();
  });

  it.each([
    [
      "rate limited",
      () => new Response(null, { status: 429, headers: { "Retry-After": "0" } }),
    ],
    ["server failure", () => new Response(null, { status: 503 })],
    [
      "network failure",
      () => Promise.reject(new TypeError("fixture connection dropped")),
    ],
  ])("keeps installation results after a report %s", async (_case, report) => {
    const { atReport } = fixture(report);
    expect(await connect(OPTIONS)).toBe(0);
    expect(install).toHaveBeenCalledTimes(3);
    expect(atReport).toHaveBeenCalledTimes(1);
    assertWarning();
  });

  it("keeps installation results when the report times out", async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    const { atReport } = fixture(async (init) => {
      deadline.abort(new DOMException("Fixture deadline elapsed", "TimeoutError"));
      init?.signal?.throwIfAborted();
      return reported();
    });

    expect(await connect(OPTIONS)).toBe(0);
    expect(timeout).toHaveBeenCalledWith(5_000);
    expect(install).toHaveBeenCalledTimes(3);
    expect(atReport).toHaveBeenCalledTimes(1);
    assertWarning();
  });
});
