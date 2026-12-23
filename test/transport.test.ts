/** Transport selection and the config written for each transport. */

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  type ClientTarget,
  SERVER_PACKAGE,
  type ServerSpec,
  install,
  installForConnect,
  readServer,
  targetById,
} from "../src/clients/index.js";
import { SERVER_PACKAGE_RANGE, serverPackageSpec } from "../src/clients/install.js";
import { specFor } from "../src/commands/index.js";
import { parseGrant } from "../src/connect/index.js";
import { ConnectClient, fetchFromCli, parseSession } from "../src/connect/session.js";
import { PACKAGE_VERSION } from "../src/version.js";

const BRAIN_CLIENT = `brain-cli/${PACKAGE_VERSION}`;

const GRANT: Parameters<typeof specFor>[0] = {
  apiKey: "brain_sk_test",
  namespace: "acme",
  routing: { kind: "project-folder" },
  backendUrl: "https://api.example.test",
  mcpUrl: "https://mcp.example.test/mcp",
};

const OPTIONS = {
  backendUrl: "https://api.example.test",
  mcpUrl: undefined,
  selfHost: false,
  clients: [],
  dryRun: false,
  noBrowser: true,
  apiKey: undefined,
  namespace: undefined,
  machine: "test",
};

describe("specFor", () => {
  it("pins the server spec to this package's declared development server", () => {
    const packageJson = JSON.parse(
      readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8"),
    ) as { devDependencies: Record<string, string> };
    expect(SERVER_PACKAGE_RANGE).toBe(packageJson.devDependencies[SERVER_PACKAGE]);
    expect(serverPackageSpec()).toContain(SERVER_PACKAGE);
  });

  it("points clients at the hosted endpoint the grant named", () => {
    const spec = specFor(GRANT, OPTIONS);
    expect(spec.transport).toBe("http");
    if (spec.transport !== "http") throw new Error("unreachable");
    expect(spec.url).toBe("https://mcp.example.test/mcp");
    expect(spec.apiKey).toBe("brain_sk_test");
    // The API base rides along for the plugin's second stored value.
    expect(spec.backendUrl).toBe("https://api.example.test");
  });

  it("takes the endpoint from the grant, which is the only place it exists", () => {
    // The deployment that issued the key is the one that knows where its MCP
    // server lives, and since the compiled-in constant was deleted there is
    // nothing else left to prefer.
    const spec = specFor(GRANT, OPTIONS);
    expect(spec.transport === "http" && spec.url).toBe(GRANT.mcpUrl);
  });

  it("falls back to the local package when the deployment hosts no server", () => {
    const spec = specFor({ ...GRANT, mcpUrl: undefined }, OPTIONS);
    expect(spec.transport).toBe("stdio");
    if (spec.transport !== "stdio") throw new Error("unreachable");
    // Pinning avoids launching a stale unversioned package from the npx cache.
    expect(spec.args).toContain(serverPackageSpec());
    expect(
      spec.args,
      "An unpinned spec is served from whatever npx last cached.",
    ).toContain(`${SERVER_PACKAGE}@${SERVER_PACKAGE_RANGE}`);
    expect(spec.args.join(" ")).toContain(SERVER_PACKAGE);
    expect(spec.env.BRAIN_MCP_API_KEY).toBe("brain_sk_test");
  });

  it("runs locally when --self-host asks for it, endpoint or not", () => {
    const spec = specFor(GRANT, { ...OPTIONS, selfHost: true });
    expect(spec.transport).toBe("stdio");
  });

  it("lets --mcp-url override the endpoint the grant named", () => {
    const spec = specFor(GRANT, { ...OPTIONS, mcpUrl: "http://127.0.0.1:8765/mcp" });
    expect(spec.transport === "http" && spec.url).toBe("http://127.0.0.1:8765/mcp");
  });
});

/**
 * A SUPPLIED KEY SKIPS THE HANDOFF, AND THE HANDOFF IS WHAT NAMED THE ENDPOINT.
 *
 * `directGrant` used to fill that gap with a compiled-in endpoint belonging to
 * ONE deployment, while `--backend` chooses another: pointed at a local or
 * self-hosted Brain it wrote every client a config dialling arc-labs staging,
 * carrying a key that deployment never issued, and printed `configured`.
 *
 * The constant is gone. One URL is supplied and the deployment at it answers
 * for the rest over `GET /v1/connect/config`, so there is no second copy left
 * to drift. What remains to prove is that SILENCE stays silent — an endpoint
 * nobody named must never reappear as a guess.
 */
describe("a deployment that names no MCP endpoint", () => {
  it("runs the server locally against the backend that issued the key", () => {
    const spec = specFor(
      { ...GRANT, backendUrl: "http://127.0.0.1:8080", mcpUrl: undefined },
      { ...OPTIONS, backendUrl: "http://127.0.0.1:8080" },
    );
    expect(spec.transport).toBe("stdio");
    if (spec.transport !== "stdio") throw new Error("unreachable");
    expect(spec.env.BRAIN_MCP_BACKEND_URL).toBe("http://127.0.0.1:8080");
  });

  it("puts no hostname of another deployment anywhere in the spec", () => {
    const spec = specFor(
      { ...GRANT, backendUrl: "http://127.0.0.1:8080", mcpUrl: undefined },
      { ...OPTIONS, backendUrl: "http://127.0.0.1:8080" },
    );
    // The bug was not one constant; it was ANY address the operator did not
    // choose ending up in a client config. Assert on the shape, not the value.
    expect(JSON.stringify(spec)).not.toContain("arc-labs.ai");
  });

  it("still lets --mcp-url name one explicitly", () => {
    const spec = specFor(
      { ...GRANT, mcpUrl: undefined },
      { ...OPTIONS, mcpUrl: "https://mcp.internal.example/mcp" },
    );
    expect(spec.transport).toBe("http");
    expect(spec.transport === "http" && spec.url).toBe(
      "https://mcp.internal.example/mcp",
    );
  });
});

describe("parseGrant", () => {
  it("carries the endpoint off the wire", () => {
    const grant = parseGrant(
      {
        id: "key-fixture",
        api_key: "k",
        namespace: "n",
        space: null,
        backend_url: "https://api.example.test",
        mcp_url: "https://mcp.example.test/mcp",
      },
      "https://fallback.test",
    );
    expect(grant.mcpUrl).toBe("https://mcp.example.test/mcp");
  });

  it("leaves the endpoint unset rather than inventing one", () => {
    // An absent `mcp_url` is a deployment that hosts no MCP server — a real
    // configuration. Defaulting it here would send a self-hoster's clients to
    // somebody else's server.
    const grant = parseGrant(
      {
        id: "key-fixture",
        api_key: "k",
        namespace: "n",
        space: null,
        backend_url: "https://api.example.test",
      },
      "https://fallback.test",
    );
    expect(grant.mcpUrl).toBeUndefined();
  });
});

/**
 * A real client with its config file redirected into a temp directory.
 *
 * The real one, not an invented target: its key and its entry spelling are the
 * subject here, and a stand-in would assert this test's own idea of the format
 * rather than the one that ships.
 */
function redirect(id: string): ClientTarget {
  const target = targetById(id);
  if (!target) throw new Error(`no client called ${id}`);
  if (target.writer.kind !== "json") throw new Error(`${id} is not a JSON client`);
  const dir = mkdtempSync(join(tmpdir(), "brain-transport-"));
  return {
    ...target,
    writer: { ...target.writer, path: join(dir, "mcp.json") },
  };
}

/** The config file of a redirected client, for reading back what was written. */
function configOf(target: ClientTarget): { path: string; key: string } {
  if (target.writer.kind !== "json") throw new Error("not a JSON client");
  return target.writer;
}

const REMOTE: ServerSpec = {
  transport: "http",
  name: "brain",
  url: "https://mcp.example.test/mcp",
  apiKey: "brain_sk_test",
  backendUrl: "https://api.example.test",
};

describe("writing a remote server into a JSON client", () => {
  it("writes url plus an Authorization header, not a command", () => {
    const target = redirect("cursor");
    const outcome = install(target, REMOTE, false);
    expect(outcome.status).toBe("configured");

    const config = configOf(target);
    const entry = readServer(config, "brain");
    expect(entry).toBeDefined();
    if (!entry || !("url" in entry)) throw new Error("expected a remote entry");
    expect(entry.url).toBe("https://mcp.example.test/mcp");
    expect(entry.headers.Authorization).toBe("Bearer brain_sk_test");
    // `serverUrl` was the older Windsurf spelling and is not what the current
    // formats read.
    expect(readFileSync(config.path, "utf8")).not.toContain("serverUrl");
  });

  it("installs a hosted grant for Cursor over HTTP with the approved space", () => {
    const target = redirect("cursor");
    const outcome = installForConnect(target, { ...REMOTE, space: "approved" }, false);
    expect(outcome.status).toBe("configured");
    expect(readServer(configOf(target), "brain")).toStrictEqual({
      url: REMOTE.url,
      headers: {
        Authorization: `Bearer ${REMOTE.apiKey}`,
        "X-Brain-Space": "approved",
      },
    });
  });

  it("recognises a remote entry as configured", () => {
    // `readServer`'s guard originally required `command`, so a perfectly good
    // remote install read back as "not set up here".
    const target = redirect("cursor");
    install(target, REMOTE, false);
    expect(readServer(configOf(target), "brain")).toBeDefined();
  });

  it("refuses to write a remote server into a client that cannot express one", () => {
    // Claude Desktop's real behaviour: a `url` entry in its config file has
    // been reported to make it rewrite the file and drop every other server.
    // Skipping with an instruction beats corrupting somebody's config.
    const target = redirect("claude-desktop");
    expect(target.transports).not.toContain("http");
    const outcome = install(target, REMOTE, false);
    expect(outcome.status).toBe("skipped");
    expect(outcome.detail).toContain("https://mcp.example.test/mcp");

    expect(readServer(configOf(target), "brain")).toBeUndefined();
  });

  it("installs a hosted grant for Claude Desktop over stdio with the approved space", () => {
    const target = redirect("claude-desktop");
    const outcome = installForConnect(target, { ...REMOTE, space: "approved" }, false);
    expect(outcome.status).toBe("configured");
    expect(readServer(configOf(target), "brain")).toEqual({
      command: "npx",
      args: ["-y", serverPackageSpec(), "--stdio"],
      env: {
        BRAIN_MCP_BACKEND_URL: REMOTE.backendUrl,
        BRAIN_MCP_API_KEY: REMOTE.apiKey,
        BRAIN_SPACE: "approved",
      },
    });
  });
});

const SESSION_BODY = {
  session_id: "session-fixture",
  session_secret: "fixture-session-secret",
  user_code: "WXYZ-2345",
  approve_url: "https://dashboard.example.test/connect",
  expires_at: "2030-01-01T00:00:00.000Z",
};

const BEGIN_INPUT = { machine: "test", machineId: "machine-fixture", clients: [] };

function limited(retryAfter?: string): Response {
  return Response.json(
    { code: "rate_limited", retry_after: 1 },
    {
      status: 429,
      headers: retryAfter === undefined ? undefined : { "Retry-After": retryAfter },
    },
  );
}

function beginFixture() {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(limited("2"))
    .mockResolvedValueOnce(Response.json(SESSION_BODY, { status: 201 }));
  const delay = vi.fn(async (_ms: number) => {
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  const client = new ConnectClient({ backendUrl: OPTIONS.backendUrl, fetch, delay });
  return { fetch, delay, client };
}

describe("connect HTTP transport", () => {
  it("waits_retry_after_on_429", async () => {
    const { client, fetch, delay } = beginFixture();
    await expect(client.begin(BEGIN_INPUT)).resolves.toMatchObject({
      sessionId: SESSION_BODY.session_id,
    });
    expect(delay.mock.calls).toEqual([[2_000, undefined]]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]).toEqual(fetch.mock.calls[0]);
  });

  it("sends_client_header", async () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version: string };
    expect(BRAIN_CLIENT).toBe(`brain-cli/${manifest.version}`);
    expect(BRAIN_CLIENT.length).toBeLessThanOrEqual(64);
    const { client, fetch } = beginFixture();
    await client.begin(BEGIN_INPUT);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [, init] of fetch.mock.calls) {
      const headers = new Headers(init?.headers);
      expect(headers.get("x-brain-client")).toBe(BRAIN_CLIENT);
      expect(headers.get("accept")).toBe("application/json");
      expect(headers.get("content-type")).toBe("application/json");
    }
  });

  it.each([
    ["Thu, 01 Jan 2026 00:00:02 GMT", 2_000],
    ["Wed, 31 Dec 2025 23:59:58 GMT", 0],
    ["0", 0],
  ])("honors a Retry-After of %s", async (header, wait) => {
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 0, 1));
    try {
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(limited(header))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const delay = vi.fn(async () => {});
      const response = await fetchFromCli(fetch, OPTIONS.backendUrl, {}, 15_000, delay);
      expect(response.status).toBe(204);
      expect(delay.mock.calls).toEqual([[wait, undefined]]);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["malformed", "2.5"],
    ["overflowing", "999999999999999999999999"],
    ["at the budget boundary", "15"],
    ["beyond the budget", "16"],
  ])("returns the original 429 when Retry-After is %s", async (_case, header) => {
    const refusal = limited(header);
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(refusal);
    const delay = vi.fn(async () => {});
    await expect(
      fetchFromCli(fetch, OPTIONS.backendUrl, {}, 15_000, delay),
    ).resolves.toBe(refusal);
    expect(delay).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("stops at a second 429 without reconnecting the stream", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(limited("1"))
      .mockResolvedValueOnce(limited("1"));
    const delay = vi.fn(async () => {});
    const client = new ConnectClient({ backendUrl: OPTIONS.backendUrl, fetch, delay });
    await expect(client.watch(parseSession(SESSION_BODY), vi.fn())).rejects.toMatchObject(
      {
        kind: "rate-limited",
      },
    );
    expect(delay).toHaveBeenCalledTimes(1);
    expect(delay).toHaveBeenCalledWith(1_000, expect.any(AbortSignal));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("does not resend a non-429 refusal", async () => {
    const refusal = new Response(null, { status: 503, headers: { "Retry-After": "1" } });
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(refusal);
    const delay = vi.fn(async () => {});
    await expect(
      fetchFromCli(fetch, OPTIONS.backendUrl, {}, 15_000, delay),
    ).resolves.toBe(refusal);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(delay).not.toHaveBeenCalled();
  });

  it("does not resend after a transport failure", async () => {
    const failure = new TypeError("fixture connection dropped");
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValueOnce(failure);
    const delay = vi.fn(async () => {});
    await expect(fetchFromCli(fetch, OPTIONS.backendUrl, {}, 15_000, delay)).rejects.toBe(
      failure,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(delay).not.toHaveBeenCalled();
  });

  it("does not resend when cancelled during the wait", async () => {
    const controller = new AbortController();
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(limited("2"));
    const delay = vi.fn(async () => controller.abort());
    await expect(
      fetchFromCli(
        fetch,
        OPTIONS.backendUrl,
        { signal: controller.signal },
        15_000,
        delay,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(delay).toHaveBeenCalledWith(2_000, controller.signal);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
