import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { credentialIdentity, identity } from "../src/clients/install-ownership.js";
import { BRAIN_INSTRUCTIONS } from "../src/clients/instructions.js";
import { NATIVE_CLIENT_ID } from "../src/clients/targets.js";
import { EXIT_CODE } from "../src/exit-code.js";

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
  | "wrong-namespace"
  | "wrong-id"
  | "missing-guide"
  | "changed-guide"
  | "missing-instructions"
  | "shadowed-instructions"
  | "changed-route"
  | "changed-credential"
  | "wrong-owned-credential"
  | "missing-profile"
  | "second-profile"
  | "missing-tool"
  | "missing-skill"
  | "masked-key"
  | "miss"
  | "recall-error"
  | "cleanup-error";
type Client = "Codex" | "Claude Code";

async function fixture(
  client: Client,
  mode: Mode,
  unrelatedMemories = 1,
  flags: string[] = [],
) {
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
          namespace: mode === "wrong-namespace" ? "another" : "fixture",
          space_id: mode === "wrong-id" ? "987" : "123",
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

    const guide = join(skillPath, "brain-memory", "references", "guide.md");
    if (mode === "missing-guide") await rm(guide);
    if (mode === "changed-guide") await writeFile(guide, "Changed guide");

    const codex = join(codexHome, "config.toml");
    const issuer = new URL(url).origin;
    const entry = {
      url,
      http_headers: { Authorization: `Bearer ${key}`, "X-Brain-Space": space },
    };
    if (client === "Codex" && mode !== "missing-profile") {
      await mkdir(codexHome);
      await writeFile(
        codex,
        `[mcp_servers.brain]
url = "${mode === "changed-route" ? `${url}/changed` : url}"
[mcp_servers.brain.http_headers]
Authorization = "Bearer ${mode === "changed-credential" ? "brain_changed" : key}"
X-Brain-Space = "${space}"
`,
      );
      if (mode !== "missing-instructions")
        await writeFile(
          join(codexHome, "AGENTS.md"),
          `Unrelated text\n${BRAIN_INSTRUCTIONS}\n`,
        );
      if (mode === "shadowed-instructions")
        await writeFile(join(codexHome, "AGENTS.override.md"), "Override without Brain");
    }

    const isClaude = client === "Claude Code";
    const claudeHome = join(home, ".claude");
    const manifest = JSON.parse(
      await readFile(resolve("clients/claude-code/.claude-plugin/plugin.json"), "utf8"),
    );
    const market = "arc-labs-ai/brain-kit";
    const marketplace = { name: "arc-labs", repo: market, installLocation: home };
    const pluginEntry = {
      id: "brain@arc-labs",
      scope: "user",
      enabled: true,
      installPath: plugin,
      version: manifest.version,
      mcpServers: manifest.mcpServers,
    };
    const options = {
      api_key: key,
      brain_url: issuer,
      brain_space: space,
      mcp_url: url,
      subject: "",
    };
    if (isClaude) {
      await mkdir(join(plugin, ".claude-plugin"));
      await mkdir(join(plugin, "hooks"));
      await writeFile(
        join(plugin, ".claude-plugin/plugin.json"),
        JSON.stringify(manifest),
      );
      await writeFile(
        join(plugin, "hooks/brain-hook.mjs"),
        mode === "masked-key"
          ? `process.exitCode = ${EXIT_CODE.FAILURE};`
          : `process.stdout.write(${JSON.stringify(JSON.stringify(options))});`,
      );
    }
    const attestation = {
      pluginId: pluginEntry.id,
      configured: ["api_key", "brain_url", "brain_space", "mcp_url"],
      inputs: { ...options, api_key: "" },
    };
    const nativeCalls = join(home, "native-calls");
    await writeFile(
      join(path, "claude"),
      `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
require("node:fs").appendFileSync(${JSON.stringify(nativeCalls)}, args + "\\n");
if (args === "plugin list --json") console.log(${JSON.stringify(JSON.stringify(isClaude ? [pluginEntry] : mode === "second-profile" ? [{ ...pluginEntry, enabled: false }] : []))});
else if (args === "plugin marketplace list --json") console.log(${JSON.stringify(JSON.stringify([marketplace]))});
else if (args === ${JSON.stringify(`plugin configure ${pluginEntry.id} --json`)}) console.log(${JSON.stringify(JSON.stringify(attestation))});
else if (args === "mcp get brain") {
  console.error('No MCP server named "brain".');
  process.exitCode = ${EXIT_CODE.FAILURE};
} else if (args !== "--version") process.exitCode = ${EXIT_CODE.FAILURE};
`,
      { mode: 0o700 },
    );
    const approval = {
      client: isClaude ? NATIVE_CLIENT_ID.CLAUDE_CODE : NATIVE_CLIENT_ID.CODEX,
      issuer,
      namespace: "fixture",
      spaceId: "123",
      credential: credentialIdentity(
        issuer,
        mode === "wrong-owned-credential" ? "brain_other_approved_key" : key,
      ),
      origin: "supplied",
      server: isClaude
        ? identity([
            [
              market,
              await realpath(home),
              pluginEntry.version,
              plugin,
              await realpath(plugin),
              manifest,
            ],
            undefined,
            undefined,
            identity([key, issuer, space, url, ""]),
          ])
        : identity(entry),
      location: isClaude ? claudeHome : codex,
      revoked: false,
      artifacts: [],
    };
    await mkdir(join(home, ".brain"));
    await writeFile(
      join(home, ".brain", "install-ownership.json"),
      JSON.stringify(
        mode === "second-profile"
          ? [
              approval,
              { ...approval, client: NATIVE_CLIENT_ID.CLAUDE_CODE, location: claudeHome },
            ]
          : mode === "missing-profile"
            ? []
            : [approval],
      ),
      { mode: 0o600 },
    );
    const result = await execute(process.execPath, [bin, "doctor", ...flags], {
      cwd: home,
      env: {
        PATH: `${path}:${process.env.PATH}`,
        HOME: home,
        CLAUDE_CONFIG_DIR: join(home, ".claude"),
        CODEX_HOME: codexHome,
        TMPDIR: home,
        ...(mode === "masked-key" ? { BRAIN_MCP_API_KEY: key } : {}),
      },
      timeout: 8_000,
    }).then(
      ({ stdout, stderr }) => ({ code: EXIT_CODE.SUCCESS, output: stdout + stderr }),
      (error: { code: unknown; stdout: string; stderr: string }) => {
        if (typeof error.code !== "number") throw error;
        return { code: error.code, output: error.stdout + error.stderr };
      },
    );
    expect(result.output).not.toContain(key);
    if (content) expect(result.output).not.toContain(content);
    expect(protocolChecks.every(Boolean)).toBe(true);
    const claudeCalls = await readFile(nativeCalls, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
    return { ...result, operations, cleanupIds, claudeCalls };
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
    expect(result.code).toBe(EXIT_CODE.SUCCESS);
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
  ["missing-guide", "native skills", []],
  ["changed-guide", "native skills", []],
  ["missing-instructions", "managed instructions", []],
  ["shadowed-instructions", "managed instructions", []],
  ["changed-route", "installed configuration or credential", []],
  ["changed-credential", "installed configuration or credential", []],
  ["wrong-owned-credential", "installed configuration or credential", []],
  ...(["wrong-namespace", "wrong-id"] as const).map(
    (mode) =>
      [
        mode,
        "workspace identity",
        ["initialize", "notifications/initialized", "tools/list", "whoami"],
      ] as const,
  ),
] as const)("refuses %s before writing", async (mode, failure, operations) => {
  const result = await fixture("Codex", mode);
  expect(result.code).toBe(EXIT_CODE.FAILURE);
  expect(result.output).toContain(`${failure} check failed`);
  expect(result.operations).toEqual(operations);
});

it("refuses a masked Claude credential before networking", async () => {
  const result = await fixture("Claude Code", "masked-key");
  expect(result.code).toBe(EXIT_CODE.FAILURE);
  expect(result.output).toContain("installed configuration or credential check failed");
  expect(result.operations).toEqual([]);
});

it("probes only the selected client when the other profile is broken", async () => {
  const result = await fixture("Codex", "second-profile", 1, ["--client", "codex"]);
  expect(result.code).toBe(EXIT_CODE.SUCCESS);
  expect(result.operations.filter((operation) => operation === "remember")).toHaveLength(
    1,
  );
  expect(result.claudeCalls).toBe("");
  expect(result.output).not.toContain("Claude Code");
});

it("fails a selected broken profile without probing the good profile", async () => {
  const result = await fixture("Codex", "second-profile", 1, ["--client", "claude-code"]);
  expect(result.code).toBe(EXIT_CODE.FAILURE);
  expect(result.operations).toEqual([]);
  expect(result.claudeCalls).toContain("plugin list --json");
  expect(result.output).not.toContain("Codex");
});

it("fails an explicitly selected absent install", async () => {
  const result = await fixture("Codex", "missing-profile", 1, ["--client", "codex"]);
  expect(result.code).toBe(EXIT_CODE.FAILURE);
  expect(result.operations).toEqual([]);
  expect(result.output).toMatch(/[x✗] +Codex[^\n]*Brain is not installed/);
});

it.each(["--local", "--key-stdin", "--dry-run"])(
  "rejects stale doctor option %s",
  async (flag) => {
    const result = await fixture("Codex", "success", 1, [flag]);
    expect(result.code).toBe(EXIT_CODE.FAILURE);
    expect(result.operations).toEqual([]);
    expect(result.output).toContain(`doctor does not accept "${flag}"`);
  },
);

it.concurrent.each([1, 10])(
  "cleans up after six recall misses with %i unrelated results",
  async (size) => {
    const result = await fixture("Codex", "miss", size);
    expect(result.code).toBe(EXIT_CODE.FAILURE);
    expect(result.output).toContain("recall deadline check failed");
    expect(result.operations.slice(5)).toEqual([...Array(6).fill("recall"), "forget"]);
    expect(result.cleanupIds).toEqual([id, true]);
  },
);

it("cleans up after a recall tool error and redacts the response", async () => {
  const result = await fixture("Claude Code", "recall-error");
  expect(result.code).toBe(EXIT_CODE.FAILURE);
  expect(result.output).toContain("recall check failed");
  expect(result.operations.slice(-2)).toEqual(["recall", "forget"]);
  expect(result.cleanupIds).toEqual([id, true]);
});

it("fails when cleanup does not confirm the exact write after recall", async () => {
  const result = await fixture("Claude Code", "cleanup-error");
  expect(result.code).toBe(EXIT_CODE.FAILURE);
  expect(result.output).toContain("cleanup check failed");
  expect(result.operations.slice(-2)).toEqual(["recall", "forget"]);
  expect(result.cleanupIds).toEqual([id, true]);
});
