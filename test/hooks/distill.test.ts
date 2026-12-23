import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runDistillJob } from "../../clients/claude-code/hooks/events/index.mjs";
import {
  MAX_WINDOWS_PER_RUN,
  WINDOW_CHARS,
  noteRecalled,
} from "../../clients/claude-code/hooks/memory/index.mjs";
import {
  loadConfig,
  silentLogger,
} from "../../clients/claude-code/hooks/runtime/index.mjs";
import { recallAnswer } from "./recall-answer.js";

// A pinned project outside the temp folders, which resolve to no project.
const PROJECTS = join(__dirname, "../../node_modules/.brain-hooks-test");
const SPACE = "demo-proj";

type Memory = { memory_id: string; text: string; space: string };

let dataDir: string;
let projectDir: string;
let transcript: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "brain-distill-"));
  mkdirSync(PROJECTS, { recursive: true });
  projectDir = mkdtempSync(join(PROJECTS, "p-"));
  mkdirSync(join(projectDir, ".brain"));
  writeFileSync(join(projectDir, ".brain", "project"), JSON.stringify({ space: SPACE }));
  transcript = join(dataDir, "t.jsonl");
});
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
});

const cfg = () =>
  loadConfig({
    CLAUDE_PLUGIN_OPTION_API_KEY: "test-key",
    CLAUDE_PLUGIN_OPTION_BRAIN_URL: "http://brain.test",
    CLAUDE_PLUGIN_DATA: dataDir,
    CLAUDE_PLUGIN_OPTION_SUBJECT: "tester",
    BRAIN_HOOKS_TIMEOUT_MS: "300",
  });

const line = (type: string, text: string) =>
  `${JSON.stringify({ type, message: { role: type, content: text } })}\n`;

/** A fake Brain over HTTP: memories per space, exact-text recall at score 1. */
function fakeBrain(seed: Memory[] = []) {
  const memories: Memory[] = [...seed];
  const stores: Memory[] = [];
  let next = 1;
  let down = false;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const space = headers["x-brain-space"] as string;
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const ok = (v: unknown) =>
      new Response(JSON.stringify(v), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (down) return new Response(JSON.stringify({ detail: "down" }), { status: 503 });
    if (String(url).endsWith("/v1/recall")) {
      return ok(
        recallAnswer(
          memories
            .filter((m) => m.space === space)
            .map((m) => ({ ...m, similarity_score: m.text === body.query ? 1 : 0.2 })),
        ),
      );
    }
    if (String(url).endsWith("/v1/memories") && init.method === "POST") {
      const m = { memory_id: String(next++), text: body.text, space };
      memories.push(m);
      stores.push(m);
      return ok({ memory_id: m.memory_id, was_deduplicated: false, ingested_at: "1" });
    }
    return ok({});
  }) as unknown as typeof fetch;
  return {
    fetchImpl,
    stores,
    setDown(v: boolean) {
      down = v;
    },
  };
}

function job(final = true) {
  const p = join(dataDir, `job-${Math.random()}.json`);
  writeFileSync(
    p,
    JSON.stringify({
      session_id: "s1",
      transcript_path: transcript,
      cwd: projectDir,
      final,
    }),
  );
  return p;
}

describe("distill job", () => {
  it("distils a long session in windows, covering its beginning", async () => {
    const turns: string[] = [];
    for (let i = 0; i < 70; i++) {
      turns.push(line(i % 2 ? "assistant" : "user", `turn ${i} ${"word ".repeat(380)}`));
    }
    writeFileSync(transcript, turns.join(""));
    const windows: string[] = [];
    const distiller = async (o: { prompt: string }) => {
      windows.push(o.prompt);
      return "NONE";
    };
    const brain = fakeBrain();
    await runDistillJob(job(), {
      cfg: cfg(),
      log: silentLogger,
      fetchImpl: brain.fetchImpl,
      distiller,
      now: () => 1_000_000,
    });
    expect(windows.length).toBeGreaterThan(1);
    expect(windows[0]).toContain("turn 0 ");
    expect(windows.at(-1)).toContain("turn 69 ");
    for (const w of windows) {
      const conversation = w.slice(w.indexOf("<conversation>"));
      expect(conversation.length).toBeLessThan(WINDOW_CHARS + 40);
    }
    // Nothing new since: the offset moved past the whole conversation.
    const first = windows.length;
    await runDistillJob(job(), {
      cfg: cfg(),
      log: silentLogger,
      fetchImpl: brain.fetchImpl,
      distiller,
      now: () => 1_000_001,
    });
    expect(windows).toHaveLength(first);
  });

  it("leaves windows past one run's cap for the next run, without repeating any", async () => {
    const turns: string[] = [];
    for (let i = 0; i < 170; i++)
      turns.push(line("user", `turn ${i} ${"word ".repeat(380)}`));
    writeFileSync(transcript, turns.join(""));
    const windows: string[] = [];
    const distiller = async (o: { prompt: string }) => {
      windows.push(o.prompt);
      return "NONE";
    };
    const deps = {
      cfg: cfg(),
      log: silentLogger,
      fetchImpl: fakeBrain().fetchImpl,
      distiller,
    };
    await runDistillJob(job(), { ...deps, now: () => 1 });
    expect(windows).toHaveLength(MAX_WINDOWS_PER_RUN);
    expect(windows.some((w) => w.includes("turn 169 "))).toBe(false);
    await runDistillJob(job(), { ...deps, now: () => 2 });
    expect(windows.length).toBeGreaterThan(MAX_WINDOWS_PER_RUN);
    expect(windows.at(-1)).toContain("turn 169 ");
    expect(new Set(windows).size).toBe(windows.length);
    const runs = windows.length;
    await runDistillJob(job(), { ...deps, now: () => 3 });
    expect(windows).toHaveLength(runs);
  });

  it("resumes at the window after the one where the distiller failed", async () => {
    const turns: string[] = [];
    for (let i = 0; i < 50; i++)
      turns.push(line("user", `turn ${i} ${"word ".repeat(380)}`));
    writeFileSync(transcript, turns.join(""));
    const seen: string[] = [];
    let fail = true;
    const distiller = async (o: { prompt: string }) => {
      seen.push(o.prompt);
      if (fail && seen.length === 2) throw new Error("model unavailable");
      return "NONE";
    };
    const deps = {
      cfg: cfg(),
      log: silentLogger,
      fetchImpl: fakeBrain().fetchImpl,
      distiller,
    };
    await expect(runDistillJob(job(), { ...deps, now: () => 1 })).rejects.toThrow();
    fail = false;
    await runDistillJob(job(), { ...deps, now: () => 2 });
    // The first window is not distilled again; the failed one is.
    expect(seen.filter((p) => p.includes("turn 0 "))).toHaveLength(1);
    expect(seen[2]).toBe(seen[1]);
  });

  it("queues facts through a Brain outage, advances, and stores them once Brain answers", async () => {
    writeFileSync(
      transcript,
      line("user", "Why does the gateway refuse writes with 409? ".repeat(20)) +
        line("assistant", "Because the BYOK shim was down. ".repeat(20)),
    );
    const prompts: string[] = [];
    const distiller = async (o: { prompt: string }) => {
      prompts.push(o.prompt);
      return "- [project] Writes fail with 409 when the BYOK shim is down.\n- [personal] The user prefers short answers.";
    };
    const brain = fakeBrain();
    brain.setDown(true);
    const deps = { cfg: cfg(), log: silentLogger, fetchImpl: brain.fetchImpl, distiller };
    await runDistillJob(job(), { ...deps, now: () => 1_000_000 });
    expect(brain.stores).toEqual([]);
    expect(readdirSync(join(dataDir, "memory", "queue"))).toHaveLength(2);

    brain.setDown(false);
    // Past the outage's retry wait.
    await runDistillJob(job(), { ...deps, now: () => 1_000_000 + 10 * 60 * 1000 });
    expect(prompts).toHaveLength(1);
    expect(
      brain.stores.map((m) => [m.space === SPACE ? "project" : "personal", m.text]),
    ).toEqual([
      ["project", "Writes fail with 409 when the BYOK shim is down."],
      ["personal", "The user prefers short answers."],
    ]);
    expect(brain.stores[1]?.space).toMatch(/^me-/);
  });

  it("does not store what echoes recalled memory or is already in the space", async () => {
    writeFileSync(
      transcript,
      line("user", "Tell me about the gateway port. ".repeat(30)),
    );
    noteRecalled(dataDir, "s1", [
      { memory_id: "88", text: "The local gateway listens on port 8080" },
    ]);
    const brain = fakeBrain([
      { memory_id: "88", text: "The local gateway listens on port 8080.", space: SPACE },
    ]);
    const prompts: string[] = [];
    const distiller = async (o: { prompt: string }) => {
      prompts.push(o.prompt);
      return [
        "- [project] The local gateway listens on port 8080.",
        "- [project] Metadata listens on port 8082 and is bound to loopback.",
      ].join("\n");
    };
    const deps = { cfg: cfg(), log: silentLogger, fetchImpl: brain.fetchImpl, distiller };
    await runDistillJob(job(), { ...deps, now: () => 1 });
    expect(prompts[0]).toContain("- The local gateway listens on port 8080");
    expect(brain.stores.map((m) => m.text)).toEqual([
      "Metadata listens on port 8082 and is bound to loopback.",
    ]);
    // A forked session re-reads the same transcript without the first one's
    // notes: the ledger and recall in the space keep both facts from repeating.
    const forked = join(dataDir, "fork.json");
    writeFileSync(
      forked,
      JSON.stringify({
        session_id: "s2",
        transcript_path: transcript,
        cwd: projectDir,
        final: true,
      }),
    );
    await runDistillJob(forked, { ...deps, now: () => 2 });
    expect(brain.stores).toHaveLength(1);
  });
});
