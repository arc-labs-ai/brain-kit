import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrainClient } from "../../clients/claude-code/hooks/brain/index.mjs";
import { recallSpaces } from "../../clients/claude-code/hooks/events/context.mjs";
import { runHook } from "../../clients/claude-code/hooks/events/index.mjs";
import {
  loadConfig,
  sessionHealth,
  silentLogger,
} from "../../clients/claude-code/hooks/runtime/index.mjs";
import { recallAnswer } from "./recall-answer.js";

type Call = { url: string; method: string; space: string };
type Line = { level: "debug" | "error"; msg: string; fields?: Record<string, unknown> };

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "brain-hooks-busy-"));
});
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const busy = (retryAfter: string) =>
  json(
    503,
    { code: "engine.unavailable", detail: "the memory engine returned an error" },
    { "retry-after": retryAfter },
  );

const hits = (marker: string) =>
  recallAnswer([
    { memory_id: `${marker}-1`, text: `${marker} memory`, similarity_score: 0.9 },
  ]);

function fakeBrain(respond: (call: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const call = {
      url: String(url),
      method: String(init.method),
      space: headers["x-brain-space"],
    };
    calls.push(call);
    return respond(call, calls.filter((c) => c.space === call.space).length);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function recorder() {
  const lines: Line[] = [];
  return {
    lines,
    log: {
      debug: (msg: string, fields?: Record<string, unknown>) =>
        lines.push({ level: "debug", msg, fields }),
      error: (msg: string, fields?: Record<string, unknown>) =>
        lines.push({ level: "error", msg, fields }),
    },
  };
}

function brainClient(fetchImpl: typeof fetch, timeoutMs: number, log = silentLogger) {
  return createBrainClient({
    baseUrl: "http://brain.test",
    apiKey: "test-key",
    subject: "u-test",
    personalSpace: "personal-u-test",
    hasProject: true,
    projectSpace: () => "github.com_acme_app",
    claimProjectSpace: () => "github.com_acme_app",
    timeoutMs,
    fetchImpl,
    log,
    health: sessionHealth(dataDir, "sess-busy"),
  });
}

function cfg(timeoutMs: string) {
  return loadConfig({
    CLAUDE_PLUGIN_OPTION_API_KEY: "test-key",
    CLAUDE_PLUGIN_OPTION_BRAIN_URL: "http://brain.test/",
    CLAUDE_PLUGIN_DATA: dataDir,
    BRAIN_HOOKS_TIMEOUT_MS: timeoutMs,
  });
}

const prompt = (sessionId: string) =>
  Readable.from([
    Buffer.from(
      JSON.stringify({
        session_id: sessionId,
        cwd: "/work/demo",
        hook_event_name: "UserPromptSubmit",
        prompt: "how does the gateway resolve a key's space?",
      }),
    ),
  ]);

describe("a busy Brain", () => {
  it("resends a parallel recall answered 503 with Retry-After, and both spaces answer", async () => {
    const { calls, fetchImpl } = fakeBrain((call, n) => {
      if (call.space === "github.com_acme_app") {
        return n === 1 ? busy("1") : json(200, hits("project"));
      }
      return json(200, hits("personal"));
    });
    const { lines, log } = recorder();
    const brain = brainClient(fetchImpl, 3000, log);
    const started = Date.now();
    const got = await recallSpaces(brain, "where are invoices stored?", 10, log);

    expect(got.project.map((h) => h.memory_id)).toEqual(["project-1"]);
    expect(got.personal.map((h) => h.memory_id)).toEqual(["personal-1"]);
    expect(calls.filter((c) => c.space === "github.com_acme_app")).toHaveLength(2);
    expect(calls.filter((c) => c.space === "personal-u-test")).toHaveLength(1);
    // The resend waited the server's Retry-After.
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    expect(lines.filter((l) => l.level === "error")).toEqual([]);
    expect(sessionHealth(dataDir, "sess-busy").blocked()).toBeUndefined();
  });

  it("stops after three attempts and leaves the session's health untouched", async () => {
    const { calls, fetchImpl } = fakeBrain(() => busy("0"));
    const { lines, log } = recorder();
    const brain = brainClient(fetchImpl, 3000, log);
    await expect(brain.recall("q", 5, { space: "personal" })).rejects.toMatchObject({
      code: "brain.busy",
      status: 503,
    });
    expect(calls).toHaveLength(3);
    expect(lines.filter((l) => l.level === "error").map((l) => l.msg)).toEqual([
      "brain busy; skipped for this hook run",
    ]);
    expect(sessionHealth(dataDir, "sess-busy").blocked()).toBeUndefined();
  });

  it("treats 429 with Retry-After as busy, and 503 without it as an outage", async () => {
    const limited = fakeBrain((_, n) =>
      n === 1
        ? json(429, { code: "rate_limited" }, { "retry-after": "0" })
        : json(200, hits("personal")),
    );
    const got = await brainClient(limited.fetchImpl, 3000).recall("q", 5, {
      space: "personal",
    });
    expect(got.hits).toHaveLength(1);
    expect(limited.calls).toHaveLength(2);
    expect(sessionHealth(dataDir, "sess-busy").blocked()).toBeUndefined();

    const down = fakeBrain(() => json(503, { code: "down" }));
    await expect(
      brainClient(down.fetchImpl, 3000).recall("q", 5, { space: "personal" }),
    ).rejects.toMatchObject({ status: 503 });
    expect(down.calls).toHaveLength(1);
    expect(sessionHealth(dataDir, "sess-busy").blocked()).toMatchObject({
      kind: "unreachable",
    });
  });

  it("logs once when the deadline cuts off the resends of both parallel recalls", async () => {
    const { calls, fetchImpl } = fakeBrain((_, n) => {
      if (n === 1) return busy("1");
      // The resend outlives the deadline, as a slow Brain does.
      return new Promise<Response>(() => {});
    });
    const abortable = (async (url: string, init: RequestInit) =>
      Promise.race([
        fetchImpl(url, init),
        new Promise<Response>((_, reject) =>
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("deadline", "TimeoutError")),
          ),
        ),
      ])) as unknown as typeof fetch;
    const { lines, log } = recorder();
    const brain = brainClient(abortable, 1500, log);
    const got = await recallSpaces(brain, "where are invoices stored?", 10, log);

    expect(got).toEqual({ project: [], personal: [], failed: false, degraded: [] });
    expect(calls).toHaveLength(4);
    expect(lines.filter((l) => l.level === "error").map((l) => l.msg)).toEqual([
      "brain busy; skipped for this hook run",
    ]);
    expect(sessionHealth(dataDir, "sess-busy").blocked()).toBeUndefined();
  });

  it("degrades a prompt whose budget runs out, without switching memory off", async () => {
    const { calls, fetchImpl } = fakeBrain(() => busy("1"));
    const { lines, log } = recorder();
    // A 300 ms budget cannot hold a 1 s wait: the prompt goes without recall.
    const out = await runHook("prompt", undefined, cfg("300"), prompt("sess-degrade"), {
      fetchImpl,
      log,
    });
    expect(out).toBe("");
    expect(calls).toHaveLength(1);
    const errors = lines.filter((l) => l.level === "error");
    expect(errors.map((l) => l.msg)).toEqual(["brain busy; skipped for this hook run"]);
    expect(sessionHealth(dataDir, "sess-degrade").blocked()).toBeUndefined();

    // The next prompt asks Brain again.
    const again = await runHook("prompt", undefined, cfg("300"), prompt("sess-degrade"), {
      fetchImpl,
      log: silentLogger,
    });
    expect(again).toBe("");
    expect(calls).toHaveLength(2);
  });

  it("still switches memory off for the session when the key is refused", async () => {
    const { calls, fetchImpl } = fakeBrain(() =>
      json(401, { code: "auth.invalid_key", detail: "bad key" }),
    );
    const out = await runHook("prompt", undefined, cfg("2000"), prompt("sess-auth"), {
      fetchImpl,
      log: silentLogger,
    });
    expect(JSON.parse(out).systemMessage).toContain("Brain memory is off");
    expect(sessionHealth(dataDir, "sess-auth").blocked()).toMatchObject({
      kind: "refused",
    });
    const before = calls.length;
    const again = await runHook("prompt", undefined, cfg("2000"), prompt("sess-auth"), {
      fetchImpl,
      log: silentLogger,
    });
    expect(again).toBe("");
    expect(calls).toHaveLength(before);
  });
});

describe("forget", () => {
  it("treats a memory the space does not hold as already absent", async () => {
    const { calls, fetchImpl } = fakeBrain(() =>
      json(404, { code: "not_found", detail: "FORGET memory 1 not found" }),
    );
    await expect(
      brainClient(fetchImpl, 2000).forget("1", { space: "personal" }),
    ).resolves.toBeUndefined();
    expect(calls).toMatchObject([{ method: "DELETE" }]);
  });

  it("still refuses when the space itself is missing", async () => {
    const { fetchImpl } = fakeBrain(() =>
      json(404, { code: "space.not_found", detail: "no such space" }),
    );
    await expect(
      brainClient(fetchImpl, 2000).forget("1", { space: "personal" }),
    ).rejects.toMatchObject({ status: 404, code: "space.not_found" });
  });
});

describe("the shared deadline", () => {
  it("reaches the SDK as the call's signal: once spent, nothing is sent", async () => {
    const { calls, fetchImpl } = fakeBrain(() => json(200, hits("late")));
    const brain = brainClient(fetchImpl, 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(brain.recall("q", 5, { space: "personal" })).rejects.toMatchObject({
      code: "aborted",
    });
    await expect(brain.store("t", "k-1", { space: "personal" })).rejects.toMatchObject({
      code: "aborted",
    });
    expect(calls).toEqual([]);
    expect(sessionHealth(dataDir, "sess-busy").blocked()).toBeUndefined();
  });

  it("aborts a call in flight when it runs out, without tripping the session", async () => {
    const seen: AbortSignal[] = [];
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        const signal = init.signal as AbortSignal;
        seen.push(signal);
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      })) as unknown as typeof fetch;
    const started = Date.now();
    await expect(
      brainClient(hanging, 150).forget("1", { space: "personal" }),
    ).rejects.toMatchObject({ code: "aborted" });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.aborted).toBe(true);
    expect(sessionHealth(dataDir, "sess-busy").blocked()).toBeUndefined();
  });
});
