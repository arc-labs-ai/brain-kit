import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";

export type Rpc = (
  method: string,
  params?: Record<string, unknown>,
  timeoutMs?: number,
) => Promise<Record<string, unknown>>;

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

async function call(
  rpc: Rpc,
  name: string,
  args: Record<string, unknown>,
  timeoutMs?: number,
) {
  const result = await rpc("tools/call", { name, arguments: args }, timeoutMs);
  if (result.isError === true) throw new Error("MCP tool refused");
  const content = Array.isArray(result.content) ? record(result.content[0]) : {};
  if (content.type !== "text" || typeof content.text !== "string") {
    throw new Error("Invalid MCP tool result");
  }
  return record(JSON.parse(content.text));
}

type Failure =
  | "initialize"
  | "tools/list"
  | "workspace identity"
  | "remember"
  | "recall deadline"
  | "recall"
  | "cleanup"
  | "recall and cleanup";
const required = ["whoami", "remember", "recall", "forget"];

export async function probeWorkspace(
  rpc: Rpc,
  approved: { namespace: string; spaceId: string; space: string },
  version: string,
): Promise<Failure | undefined> {
  let stage: Failure = "initialize";
  try {
    const init = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "brain-doctor", version },
    });
    if (typeof record(init.serverInfo).name !== "string") return stage;
    await rpc("notifications/initialized");

    stage = "tools/list";
    const { tools } = await rpc("tools/list");
    if (
      !Array.isArray(tools) ||
      !required.every((name) => tools.some((tool) => record(tool).name === name))
    ) {
      return stage;
    }

    stage = "workspace identity";
    const identity = await call(rpc, "whoami", {});
    if (
      identity.namespace !== approved.namespace ||
      identity.space_id !== approved.spaceId ||
      (identity.space !== approved.space && identity.space_id !== approved.space)
    )
      return stage;

    stage = "remember";
    const token = randomUUID();
    const content = `Temporary Brain doctor probe ${token}`;
    const receipt = await call(rpc, "remember", {
      content,
      force: true,
      client_request_id: token,
      subject: "brain-doctor",
    });
    if (typeof receipt.memory_id !== "string" || !receipt.memory_id.trim()) return stage;

    return await recallAndClean(rpc, receipt.memory_id, content);
  } catch {
    return stage;
  }
}

async function recallAndClean(
  rpc: Rpc,
  id: string,
  content: string,
): Promise<Failure | undefined> {
  let failure: Failure | undefined = "recall deadline";
  try {
    const deadline = performance.now() + 3_000;
    for (let attempt = 0; attempt < 6; attempt++) {
      const remaining = Math.floor(deadline - performance.now());
      if (remaining <= 0) break;
      const answer = await call(
        rpc,
        "recall",
        {
          query: content,
          max_results: 10,
          detail: "full",
        },
        remaining,
      );
      if (performance.now() >= deadline) break;
      if (
        Array.isArray(answer.memories) &&
        answer.memories.some(
          (hit) => record(hit).memory_id === id && record(hit).text === content,
        )
      ) {
        failure = undefined;
        break;
      }
      if (attempt < 5)
        await delay(Math.max(0, Math.min(500, deadline - performance.now())));
    }
  } catch {
    failure = "recall";
  } finally {
    if (!(await confirmCleanup(rpc, id))) {
      failure = failure ? "recall and cleanup" : "cleanup";
    }
  }
  return failure;
}

async function confirmCleanup(rpc: Rpc, id: string): Promise<boolean> {
  try {
    const result = await call(rpc, "forget", { memory_id: id, hard: true });
    return result.memory_id === id && typeof result.was_already_forgotten === "boolean";
  } catch {
    return false;
  }
}
