import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { getStaticTOMLValue, parseTOML } from "toml-eslint-parser";
import {
  InstallOwnership,
  artifactIdentity,
  credentialIdentity,
  identity,
  optionalText,
} from "../clients/install-ownership.js";
import {
  KEY_PREFIX,
  SERVER_NAME,
  activePluginFolder,
  claudePluginSnapshot,
  serverLocation,
} from "../clients/install.js";
import { BRAIN_INSTRUCTIONS, instructionsFile } from "../clients/instructions.js";
import { available } from "../clients/run.js";
import { bundledSkillsDir } from "../clients/skills.js";
import {
  DOCTOR_CLIENT_IDS,
  NATIVE_CLIENT_ID,
  agentSkillsDir,
  targetById,
} from "../clients/targets.js";
import { EXIT_CODE, type ExitCode } from "../exit-code.js";
import { heading, item } from "../ui.js";
import { type Rpc, probeWorkspace, record } from "./doctor-probe.js";

export type DoctorOptions = {
  version: string;
  clients: string[];
};

type Transport =
  | { kind: "http"; url: string; headers: Record<string, string> }
  | { kind: "stdio"; command: string; args: string[]; env: NodeJS.ProcessEnv };
type Installation = {
  transport: Transport;
  space: string;
  skills: string;
  key: string;
  server: string;
};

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
  server: string,
): Installation {
  const endpoint = new URL(url);
  const space = headers["x-brain-space"];
  const authorization = headers.authorization;
  check(
    (endpoint.protocol === "https:" || endpoint.protocol === "http:") &&
      !endpoint.username &&
      !endpoint.password &&
      space &&
      typeof authorization === "string" &&
      authorization.startsWith(`Bearer ${KEY_PREFIX}`),
  );
  return {
    transport: { kind: "http", url, headers },
    space,
    skills,
    key: authorization.slice("Bearer ".length),
    server,
  };
}

function claudeInstallation(bin: string, managed: boolean): Installation | undefined {
  if (!managed && !available(bin)) return undefined;
  const snapshot = claudePluginSnapshot(bin);
  if (snapshot.kind === "absent") return undefined;
  check(snapshot.kind === "active");
  const folder = activePluginFolder(bin);
  check(folder);
  return httpInstallation(
    snapshot.mcpUrl,
    {
      authorization: `Bearer ${snapshot.key}`,
      "x-brain-space": snapshot.space,
    },
    join(folder, "skills"),
    snapshot.fingerprint,
  );
}

function codexInstallation(path: string): Installation | undefined {
  const source = optionalText(path);
  if (source === undefined) return undefined;
  const config = record(getStaticTOMLValue(parseTOML(source)));
  const raw = record(config.mcp_servers)[SERVER_NAME];
  if (raw === undefined) return undefined;
  const entry = record(raw);
  check(entry.enabled !== false);
  const skills = agentSkillsDir();
  const server = identity(entry);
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
    return httpInstallation(entry.url, headers, skills, server);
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
  const key = env.BRAIN_MCP_API_KEY;
  check(
    typeof command === "string" &&
      command &&
      Array.isArray(args) &&
      args.every((arg): arg is string => typeof arg === "string") &&
      typeof key === "string" &&
      key.startsWith(KEY_PREFIX) &&
      space,
  );
  return { transport: { kind: "stdio", command, args, env }, space, skills, key, server };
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

function verifySkillFiles(shipped: string, installed: string): void {
  for (const entry of readdirSync(shipped, { withFileTypes: true })) {
    const source = join(shipped, entry.name);
    const path = join(installed, entry.name);
    if (entry.isDirectory()) verifySkillFiles(source, path);
    else check(readFileSync(source).equals(readFileSync(path)));
  }
}

function verifySkills(path: string): void {
  const shipped = bundledSkillsDir();
  for (const skill of readdirSync(shipped, { withFileTypes: true })) {
    if (skill.isDirectory()) {
      verifySkillFiles(join(shipped, skill.name), join(path, skill.name));
    }
  }
}

function verifyCodexInstructions(): void {
  const path = instructionsFile(NATIVE_CLIENT_ID.CODEX);
  const expected = createHash("sha256").update(BRAIN_INSTRUCTIONS).digest("hex");
  check(path && artifactIdentity("instructions", path) === expected);
}

export async function doctor(options: DoctorOptions): Promise<ExitCode> {
  heading("brain doctor", "Checks installed Brain clients and runs a workspace probe.");
  const selected = new Set(options.clients);
  if (
    [...selected].some(
      (id) => !DOCTOR_CLIENT_IDS.some((supportedId) => supportedId === id),
    )
  ) {
    item("fail", "doctor", `Choose ${DOCTOR_CLIENT_IDS.join(" or ")} with --client.`);
    return EXIT_CODE.FAILURE;
  }
  let ownership: InstallOwnership;
  try {
    ownership = new InstallOwnership();
  } catch {
    item("fail", "doctor", "Managed installation ownership check failed");
    return EXIT_CODE.FAILURE;
  }
  let checked = 0;
  let failures = 0;
  for (const id of DOCTOR_CLIENT_IDS) {
    if (selected.size && !selected.has(id)) continue;
    const target = targetById(id);
    check(target && target.writer.kind !== "json");
    const label = target.label;
    let stage = "installed configuration or credential";
    try {
      const approved = ownership.get(id);
      const location = serverLocation(target);
      const installation =
        target.writer.kind === "plugin"
          ? claudeInstallation(target.writer.bin, approved !== undefined)
          : codexInstallation(location);
      if (!installation) {
        if (selected.size || approved) {
          failures++;
          item("fail", label, "Brain is not installed");
        } else {
          item("skip", label, "Brain is not installed");
        }
        continue;
      }
      check(
        approved &&
          !approved.revoked &&
          approved.location === location &&
          approved.server === installation.server &&
          approved.credential === credentialIdentity(approved.issuer, installation.key),
      );
      checked++;
      stage = "native skills";
      verifySkills(installation.skills);
      if (id === NATIVE_CLIENT_ID.CODEX) {
        stage = "managed instructions";
        verifyCodexInstructions();
      }
      stage = "MCP transport";
      const scope = {
        namespace: approved.namespace,
        spaceId: approved.spaceId,
        space: installation.space,
      };
      const probe = (rpc: Rpc) => probeWorkspace(rpc, scope, options.version);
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
    } catch {
      failures++;
      item("fail", label, `${stage} check failed`);
    }
  }
  if (checked === 0 && failures === 0)
    item("fail", "doctor", "No Brain installation found. Run brain connect.");
  return checked > 0 && failures === 0 ? EXIT_CODE.SUCCESS : EXIT_CODE.FAILURE;
}
