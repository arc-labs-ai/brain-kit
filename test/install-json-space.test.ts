import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, it } from "vitest";
import { install, readServer, targetById } from "../src/clients/index.js";
import type { RemoteSpec, StdioSpec } from "../src/clients/targets.js";

const clients = [
  "cursor",
  "vscode",
  "windsurf",
  "zed",
  "cline",
  "gemini-cli",
  "copilot-cli",
  "warp",
];

const remote: RemoteSpec = {
  transport: "http",
  name: "brain",
  url: "https://mcp.example.test/mcp",
  apiKey: "brain_sk_fixture",
  backendUrl: "https://api.example.test",
};

const local: StdioSpec = {
  transport: "stdio",
  name: remote.name,
  command: "npx",
  args: ["-y", "@brain-db/mcp", "--stdio"],
  env: {
    BRAIN_MCP_API_KEY: remote.apiKey,
    BRAIN_MCP_BACKEND_URL: remote.backendUrl,
  },
};

it.each(clients)("%s saves and clears the fixed space for HTTP and stdio", (id) => {
  const target = targetById(id);
  if (target?.writer.kind !== "json") throw new Error(`${id} is not a JSON client`);

  const dir = mkdtempSync(join(tmpdir(), `brain-json-space-${id}-`));
  try {
    const writer = { ...target.writer, path: join(dir, basename(target.writer.path)) };
    const fixture = { ...target, writer };
    const sibling = { command: "other-server", args: ["--stdio"] };
    writeFileSync(writer.path, JSON.stringify({ [writer.key]: { other: sibling } }));

    const bearer = { Authorization: `Bearer ${remote.apiKey}` };
    expect(install(fixture, { ...remote, space: "approved" }, false).status).toBe(
      "configured",
    );
    expect(readServer(writer, remote.name)).toMatchObject({
      headers: { ...bearer, "X-Brain-Space": "approved" },
    });

    expect(install(fixture, remote, false).status).toBe("configured");
    expect(readServer(writer, remote.name)).toEqual(
      expect.objectContaining({ headers: bearer }),
    );
    expect(readServer(writer, "other")).toEqual(sibling);

    expect(
      install(
        fixture,
        { ...local, env: { ...local.env, BRAIN_SPACE: "approved" } },
        false,
      ).status,
    ).toBe("configured");
    expect(readServer(writer, local.name)).toMatchObject({
      command: local.command,
      env: { ...local.env, BRAIN_SPACE: "approved" },
    });

    expect(install(fixture, local, false).status).toBe("configured");
    expect(readServer(writer, local.name)).toEqual(
      expect.objectContaining({ command: local.command, env: local.env }),
    );
    expect(readServer(writer, "other")).toEqual(sibling);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
