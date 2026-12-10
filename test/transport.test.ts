/** Transport selection and the config written for each transport. */

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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
import type { Grant } from "../src/connect/session.js";

const GRANT: Grant = {
  apiKey: "brain_sk_test",
  namespace: "acme",
  space: null,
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
 * `--key` SKIPS THE HANDOFF, AND THE HANDOFF IS WHAT NAMED THE ENDPOINT.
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
