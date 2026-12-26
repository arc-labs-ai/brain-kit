import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const execute = promisify(execFile);
const key = "brain_fixture_doctor_private";
const id = "884422110099887766554433221100";
const wrongId = "995533221100998877665544332211";
const space = "fixture-space";
const root = resolve(process.cwd(), "../.work/scratchpad/372-brain-cli-and-skills");
const bin = resolve("dist/bin.js");
const skills = resolve("skills");

type Mode =
  | "success"
  | "wrong-space"
  | "missing-tool"
  | "missing-skill"
  | "masked-key"
  | "miss"
  | "recall-error"
  | "cleanup-error";
type Client = "Codex" | "Claude Code";

async function fixture(client: Client, mode: Mode, unrelatedMemories = 1) {
  await mkdir(root, { recursive: true });
  const home = await mkdtemp(join(root, "doctor-test-"));
  let content = "";
  const operations: string[] = [];
  const protocolChecks: boolean[] = [];
  const cleanupIds: unknown[] = [];
  const server = createServer(async (req, res) => {
    let input = "";
    for await (const chunk of req) input += chunk;
    const rpc = JSON.parse(input);
    protocolChecks.push(
      req.headers.authorization === `Bearer ${key}` &&
        req.headers["x-brain-space"] === space &&
        (rpc.method === "initialize" ||
          (req.headers["mcp-session-id"] === "fixture-session" &&
            req.headers["mcp-protocol-version"] === "2025-06-18")),
    );
    const name = rpc.params?.name ?? rpc.method;
    operations.push(name);
    if (name === "notifications/initialized") {
      res.writeHead(202).end();
      return;
    }
    const args = rpc.params?.arguments;
    let body: unknown;
    let isError = false;
    switch (name) {
      case "initialize":
        res.setHeader("mcp-session-id", "fixture-session");
        body = { protocolVersion: "2025-06-18", serverInfo: { name: "fixture" } };
        break;
      case "tools/list":
        body = {
          tools: [
            "whoami",
            "remember",
            "recall",
            ...(mode === "missing-tool" ? [] : ["forget"]),
          ].map((name) => ({ name })),
        };
        break;
      case "whoami":
        body = {
          namespace: "fixture",
          space_id: "123",
          space: mode === "wrong-space" ? "other" : space,
        };
        break;
      case "remember":
        content = args.content;
        body = { memory_id: id };
        break;
      case "recall":
        isError = mode === "recall-error";
        body = isError
          ? { private: key, content }
          : {
              memories:
                mode === "miss"
                  ? [
                      { memory_id: wrongId, text: content },
                      ...Array.from({ length: unrelatedMemories - 1 }, () => ({
                        memory_id: "1",
                        text: "unrelated",
                      })),
                    ]
                  : [{ memory_id: id, text: content }],
            };
        break;
      case "forget":
        cleanupIds.push(args.memory_id, args.hard);
        body =
          mode === "cleanup-error"
            ? { memory_id: wrongId, was_already_forgotten: false, private: key, content }
            : { memory_id: id, was_already_forgotten: false };
        break;
    }
    const result =
      rpc.method === "tools/call"
        ? { isError, content: [{ type: "text", text: JSON.stringify(body) }] }
        : body;
    const message = JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result });
    if (client === "Claude Code" && name === "initialize") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`event: message\r\ndata: ${message}\r\n\r\n`);
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(message);
  });

  try {
    await new Promise<void>((ready, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", ready);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP fixture");
    const url = `http://127.0.0.1:${address.port}/mcp`;
    const codexHome = join(home, "codex");
    const plugin = join(home, "plugin");
    const path = join(home, "bin");
    await mkdir(path);
    const skillPath =
      client === "Codex" ? join(home, ".agents", "skills") : join(plugin, "skills");
    await cp(skills, skillPath, { recursive: true });
    if (mode === "missing-skill")
      await rm(join(skillPath, "brain-memory"), { recursive: true });

    if (client === "Codex") {
      await mkdir(codexHome);
      await writeFile(
        join(codexHome, "config.toml"),
        `
[mcp_servers.brain]
url = "${url}"
[mcp_servers.brain.http_headers]
Authorization = "Bearer ${key}"
X-Brain-Space = "${space}"
`,
      );
    }
    const pluginList =
      client === "Claude Code"
        ? [
            {
              id: "brain@arc-labs",
              scope: "user",
              enabled: true,
              readFromFolder: plugin,
              mcpServers: {
                brain: {
                  type: "http",
                  url: "${user_config.mcp_url}",
                  headers: {
                    Authorization: "Bearer ${user_config.api_key}",
                    "X-Brain-Space": "${user_config.brain_space}",
                  },
                },
              },
            },
          ]
        : [];
    const options = {
      pluginId: "brain@arc-labs",
      configured: ["api_key", "brain_space", "mcp_url"],
      inputs: {
        api_key: "",
        brain_space: space,
        mcp_url: url,
      },
    };
    await writeFile(
      join(path, "claude"),
      `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args === "plugin list --json") console.log(${JSON.stringify(JSON.stringify(pluginList))});
else if (args === "plugin configure brain@arc-labs --json") console.log(${JSON.stringify(JSON.stringify(options))});
else process.exitCode = 1;
`,
      { mode: 0o700 },
    );
    const result = await execute(process.execPath, [bin, "doctor"], {
      cwd: home,
      env: {
        PATH: `${path}:${process.env.PATH}`,
        HOME: home,
        CLAUDE_CONFIG_DIR: join(home, ".claude"),
        CODEX_HOME: codexHome,
        TMPDIR: home,
        ...(client === "Claude Code" && mode !== "masked-key"
          ? {
              CLAUDE_PLUGIN_OPTION_API_KEY: key,
              CLAUDE_PLUGIN_OPTION_MCP_URL: url,
              CLAUDE_PLUGIN_OPTION_BRAIN_SPACE: space,
            }
          : {}),
      },
      timeout: 8_000,
    }).then(
      ({ stdout, stderr }) => ({ code: 0, output: stdout + stderr }),
      (error: { code: unknown; stdout: string; stderr: string }) => {
        if (typeof error.code !== "number") throw error;
        return { code: error.code, output: error.stdout + error.stderr };
      },
    );
    expect(result.output).not.toContain(key);
    if (content) expect(result.output).not.toContain(content);
    expect(protocolChecks.every(Boolean)).toBe(true);
    return { ...result, operations, cleanupIds };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((closed) => server.close(() => closed()));
    await rm(home, { recursive: true });
  }
}

it.each(["Codex", "Claude Code"] as const)(
  "proves the %s workspace from installed settings",
  async (client) => {
    const result = await fixture(client, "success");
    expect(result.code).toBe(0);
    expect(result.operations).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      "whoami",
      "remember",
      "recall",
      "forget",
    ]);
    expect(result.cleanupIds).toEqual([id, true]);
  },
);

it.each([
  [
    "wrong-space",
    "workspace identity",
    ["initialize", "notifications/initialized", "tools/list", "whoami"],
  ],
  [
    "missing-tool",
    "tools/list",
    ["initialize", "notifications/initialized", "tools/list"],
  ],
  ["missing-skill", "native skills", []],
] as const)("refuses %s before writing", async (mode, failure, operations) => {
  const result = await fixture("Codex", mode);
  expect(result.code).toBe(1);
  expect(result.output).toContain(`${failure} check failed`);
  expect(result.operations).toEqual(operations);
});

it("refuses a masked Claude credential before networking", async () => {
  const result = await fixture("Claude Code", "masked-key");
  expect(result.code).toBe(1);
  expect(result.output).toContain(
    "Installed credential is only available inside the Brain plugin hook context",
  );
  expect(result.operations).toEqual([]);
});

it.concurrent.each([1, 10])(
  "cleans up after six recall misses with %i unrelated results",
  async (size) => {
    const result = await fixture("Codex", "miss", size);
    expect(result.code).toBe(1);
    expect(result.output).toContain("recall deadline check failed");
    expect(result.operations.slice(5)).toEqual([...Array(6).fill("recall"), "forget"]);
    expect(result.cleanupIds).toEqual([id, true]);
  },
);

it("cleans up after a recall tool error and redacts the response", async () => {
  const result = await fixture("Claude Code", "recall-error");
  expect(result.code).toBe(1);
  expect(result.output).toContain("recall check failed");
  expect(result.operations.slice(-2)).toEqual(["recall", "forget"]);
  expect(result.cleanupIds).toEqual([id, true]);
});

it("fails when cleanup does not confirm the exact write after recall", async () => {
  const result = await fixture("Claude Code", "cleanup-error");
  expect(result.code).toBe(1);
  expect(result.output).toContain("cleanup check failed");
  expect(result.operations.slice(-2)).toEqual(["recall", "forget"]);
  expect(result.cleanupIds).toEqual([id, true]);
});
