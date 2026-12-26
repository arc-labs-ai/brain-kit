import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { getStaticTOMLValue, parseTOML } from "toml-eslint-parser";
import { codexConfigPath } from "../clients/codex-config.js";
import { KEY_PREFIX, MARKETPLACE, PLUGIN, SERVER_NAME } from "../clients/install.js";
import { jsonFrom, run } from "../clients/run.js";
import { bundledSkillsDir } from "../clients/skills.js";
import { agentSkillsDir } from "../clients/targets.js";
import { heading, item } from "../ui.js";
import { type Rpc, probeWorkspace, record } from "./doctor-probe.js";

export type DoctorOptions = {
  version: string;
  backendUrl: string | undefined;
  mcpUrl: string | undefined;
  apiKey: string | undefined;
};

type Transport =
  | { kind: "http"; url: string; headers: Record<string, string> }
  | { kind: "stdio"; command: string; args: string[]; env: NodeJS.ProcessEnv };

type Installation = {
  transport: Transport;
  space: string;
  skills: string;
};

const pluginId = `${PLUGIN}@${MARKETPLACE}`;

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid installed configuration or MCP response");
}

function httpInstallation(
  url: string,
  headers: Record<string, string>,
  skills: string,
): Installation {
  const endpoint = new URL(url);
  const space = headers["x-brain-space"];
  check(
    (endpoint.protocol === "https:" || endpoint.protocol === "http:") &&
      !endpoint.username &&
      !endpoint.password &&
      space &&
      headers.authorization?.startsWith(`Bearer ${KEY_PREFIX}`),
  );
  return { transport: { kind: "http", url, headers }, space, skills };
}

class ClaudeCredentialUnavailable extends Error {}

function claudeInstallation(): Installation | undefined {
  const listed = run("claude", ["plugin", "list", "--json"], { timeoutMs: 15_000 });
  if (listed.missing) return undefined;
  const plugins = jsonFrom(listed);
  check(listed.code === 0 && Array.isArray(plugins));
  const plugin = plugins
    .map(record)
    .find((entry) => entry.id === pluginId && entry.scope === "user");
  if (!plugin) return undefined;
  const folder = text(plugin.readFromFolder) || text(plugin.installPath);
  const server = record(record(plugin.mcpServers)[SERVER_NAME]);
  const headers = record(server.headers);
  check(
    plugin.enabled === true &&
      folder &&
      server.type === "http" &&
      server.url === "${user_config.mcp_url}" &&
      headers.Authorization === "Bearer ${user_config.api_key}" &&
      headers["X-Brain-Space"] === "${user_config.brain_space}",
  );

  const options = run("claude", ["plugin", "configure", pluginId, "--json"], {
    timeoutMs: 15_000,
  });
  const config = record(jsonFrom(options));
  const inputs = record(config.inputs);
  check(
    options.code === 0 &&
      config.pluginId === pluginId &&
      Array.isArray(config.configured) &&
      ["api_key", "brain_space", "mcp_url"].every((name) =>
        (config.configured as unknown[]).includes(name),
      ),
  );
  const key = process.env.CLAUDE_PLUGIN_OPTION_API_KEY;
  if (
    !key ||
    process.env.CLAUDE_PLUGIN_OPTION_MCP_URL !== inputs.mcp_url ||
    process.env.CLAUDE_PLUGIN_OPTION_BRAIN_SPACE !== inputs.brain_space
  ) {
    throw new ClaudeCredentialUnavailable();
  }
  return httpInstallation(
    text(inputs.mcp_url),
    {
      authorization: `Bearer ${key}`,
      "x-brain-space": text(inputs.brain_space),
    },
    join(folder, "skills"),
  );
}

function codexInstallation(): Installation | undefined {
  let source: string;
  try {
    source = readFileSync(codexConfigPath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const config = record(getStaticTOMLValue(parseTOML(source)));
  const raw = record(config.mcp_servers)[SERVER_NAME];
  if (raw === undefined) return undefined;
  const entry = record(raw);
  check(entry.enabled !== false);
  const skills = agentSkillsDir();
  if (typeof entry.url === "string") {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(record(entry.env_http_headers))) {
      const resolved = process.env[text(value)];
      check(resolved !== undefined);
      headers[name.toLowerCase()] = resolved;
    }
    for (const [name, value] of Object.entries(record(entry.http_headers))) {
      check(typeof value === "string");
      headers[name.toLowerCase()] = value;
    }
    if (typeof entry.bearer_token_env_var === "string") {
      headers.authorization = `Bearer ${process.env[entry.bearer_token_env_var] ?? ""}`;
    }
    return httpInstallation(entry.url, headers, skills);
  }

  const { command, args = [] } = entry;
  const env: NodeJS.ProcessEnv = {};
  for (const name of ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR"])
    env[name] = process.env[name];
  if (Array.isArray(entry.env_vars)) {
    for (const name of entry.env_vars) {
      if (typeof name === "string") env[name] = process.env[name];
    }
  }
  for (const [name, value] of Object.entries(record(entry.env))) {
    check(typeof value === "string");
    env[name] = value;
  }
  const space = env.BRAIN_SPACE;
  check(
    typeof command === "string" &&
      command &&
      Array.isArray(args) &&
      args.every((arg): arg is string => typeof arg === "string") &&
      env.BRAIN_MCP_API_KEY?.startsWith(KEY_PREFIX) &&
      space,
  );
  return { transport: { kind: "stdio", command, args, env }, space, skills };
}

function rpcResult(message: unknown, id: number): Record<string, unknown> {
  const response = record(message);
  check(
    response.jsonrpc === "2.0" &&
      response.id === id &&
      !response.error &&
      response.result &&
      typeof response.result === "object" &&
      !Array.isArray(response.result),
  );
  return record(response.result);
}

function httpRpc(transport: Extract<Transport, { kind: "http" }>): Rpc {
  let sequence = 0;
  let session: string | null = null;
  let protocol: string | undefined;
  return async (method, params, timeoutMs = 10_000) => {
    const id = method.startsWith("notifications/") ? undefined : ++sequence;
    const response = await fetch(transport.url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        ...transport.headers,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(session ? { "mcp-session-id": session } : {}),
        ...(protocol ? { "mcp-protocol-version": protocol } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    if (!response.ok || id === undefined) {
      await response.body?.cancel();
      check(response.ok);
      return {};
    }
    const result = rpcResult(await readHttpMessage(response, id), id);
    if (method === "initialize") {
      session = response.headers.get("mcp-session-id");
      check(typeof result.protocolVersion === "string" && result.protocolVersion);
      protocol = result.protocolVersion;
    }
    return result;
  };
}

async function readHttpMessage(response: Response, id: number): Promise<unknown> {
  if (!response.headers.get("content-type")?.includes("text/event-stream"))
    return response.json();
  const reader = response.body?.getReader();
  check(reader);
  const decoder = new TextDecoder();
  let pending = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      check(!chunk.done);
      pending += decoder.decode(chunk.value, { stream: true });
      let boundary = /\r?\n\r?\n/.exec(pending);
      while (boundary) {
        const frame = pending.slice(0, boundary.index);
        pending = pending.slice(boundary.index + boundary[0].length);
        const data = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");
        if (data) {
          const message: unknown = JSON.parse(data);
          if (record(message).id === id) return message;
        }
        boundary = /\r?\n\r?\n/.exec(pending);
      }
      check(pending.length < 1_048_576);
    }
  } finally {
    await reader.cancel();
  }
}

async function withStdio<T>(
  transport: Extract<Transport, { kind: "stdio" }>,
  probe: (rpc: Rpc) => Promise<T>,
): Promise<T> {
  const child = spawn(transport.command, transport.args, {
    env: transport.env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = createInterface({ input: child.stdout });
  let sequence = 0;
  let closed = false;
  const stop = () => {
    closed = true;
  };
  child.on("error", stop);
  child.stdin.on("error", stop);
  lines.on("close", stop);
  try {
    return await probe(
      (method, params, timeoutMs = 10_000) =>
        new Promise((resolve, reject) => {
          check(!closed);
          const id = method.startsWith("notifications/") ? undefined : ++sequence;
          const finish = (error?: unknown, result?: Record<string, unknown>) => {
            clearTimeout(timer);
            lines.off("line", read);
            lines.off("close", fail);
            child.off("error", fail);
            if (error) reject(error);
            else resolve(result ?? {});
          };
          const fail = () => finish(new Error("MCP stdio unavailable"));
          const read = (line: string) => {
            try {
              const message: unknown = JSON.parse(line);
              if (id !== undefined && record(message).id === id) {
                finish(undefined, rpcResult(message, id));
              }
            } catch (error) {
              finish(error);
            }
          };
          const timer = setTimeout(fail, timeoutMs);
          if (id !== undefined) lines.on("line", read);
          lines.once("close", fail);
          child.once("error", fail);
          child.stdin.write(
            `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
            (error) => {
              if (error) finish(error);
              else if (id === undefined) finish();
            },
          );
        }),
    );
  } finally {
    lines.close();
    child.kill();
  }
}

function verifySkills(path: string): void {
  for (const skill of readdirSync(bundledSkillsDir(), { withFileTypes: true })) {
    if (!skill.isDirectory()) continue;
    const source = readFileSync(join(path, skill.name, "SKILL.md"), "utf8").replaceAll(
      "\r\n",
      "\n",
    );
    const frontmatter = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(source)?.[1] ?? "";
    check(
      frontmatter.split("\n").includes(`name: ${skill.name}`) &&
        /^description:[ \t]*\S/m.test(frontmatter),
    );
  }
}

export async function doctor(options: DoctorOptions): Promise<number> {
  heading("brain doctor", "Checks installed Brain clients and runs a workspace probe.");
  let checked = 0;
  let failures = 0;
  for (const [label, load] of [
    ["Claude Code", claudeInstallation],
    ["Codex", codexInstallation],
  ] as const) {
    let stage = "installed configuration or credential";
    try {
      const installation = load();
      if (!installation) {
        item("skip", label, "Brain is not installed");
        continue;
      }
      checked++;
      stage = "native skills";
      verifySkills(installation.skills);
      stage = "MCP transport";
      const probe = (rpc: Rpc) =>
        probeWorkspace(rpc, installation.space, options.version);
      const failure =
        installation.transport.kind === "http"
          ? await probe(httpRpc(installation.transport))
          : await withStdio(installation.transport, probe);
      if (failure) {
        stage = failure;
        throw new Error("Workspace probe failed");
      }
      item(
        "ok",
        label,
        "Workspace identity, MCP tools, skills, write, recall and cleanup verified",
      );
    } catch (error) {
      failures++;
      item(
        "fail",
        label,
        error instanceof ClaudeCredentialUnavailable
          ? "Installed credential is only available inside the Brain plugin hook context"
          : `${stage} check failed`,
      );
    }
  }
  if (checked === 0 && failures === 0)
    item("fail", "doctor", "No Brain installation found. Run brain connect.");
  return checked > 0 && failures === 0 ? 0 : 1;
}
