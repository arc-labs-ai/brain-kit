import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runHook } from "../../clients/claude-code/hooks/events/index.mjs";
import {
  loadConfig,
  silentLogger,
} from "../../clients/claude-code/hooks/runtime/index.mjs";
import { recallAnswer } from "./recall-answer.js";

// A pinned project outside the temp folders, which resolve to no project.
const PROJECTS = join(__dirname, "../../node_modules/.brain-hooks-test");

type Call = {
  method: string;
  url: string;
  space: string;
  body: Record<string, unknown> | undefined;
};

let dataDir: string;
let projectDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "brain-remember-"));
  mkdirSync(PROJECTS, { recursive: true });
  projectDir = mkdtempSync(join(PROJECTS, "r-"));
  mkdirSync(join(projectDir, ".brain"));
  writeFileSync(
    join(projectDir, ".brain", "project"),
    JSON.stringify({ space: "demo-proj" }),
  );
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
    BRAIN_HOOKS_TIMEOUT_MS: "1000",
  });

function fake(respond: (c: Call) => Response) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const c: Call = {
      method: String(init.method),
      url: String(url),
      space: (init.headers as Record<string, string>)["x-brain-space"] as string,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(c);
    return respond(c);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const json = (status: number, v: unknown) =>
  new Response(JSON.stringify(v), {
    status,
    headers: { "content-type": "application/json" },
  });

async function prompt(text: string, fetchImpl: typeof fetch) {
  const out = await runHook(
    "prompt",
    undefined,
    cfg(),
    Readable.from([
      Buffer.from(JSON.stringify({ session_id: "s1", cwd: projectDir, prompt: text })),
    ]),
    { fetchImpl, log: silentLogger, env: { CLAUDE_PROJECT_DIR: "" } },
  );
  return out === "" ? {} : JSON.parse(out);
}

describe("remember on prompt", () => {
  it("shows the user one line when the fact could not be saved, and queues it", async () => {
    const { fetchImpl } = fake((c) =>
      c.url.endsWith("/v1/memories")
        ? json(503, { detail: "the memory engine returned an error" })
        : json(200, recallAnswer([])),
    );
    const out = await prompt("remember that the staging DB is on port 5442", fetchImpl);
    const notice: string = out.systemMessage;
    expect(notice).toMatch(
      /^Brain did not save what you asked to remember "The staging DB/m,
    );
    expect(notice).toContain("queued for retry");
    expect(
      notice.split("\n").filter((l) => l.startsWith("Brain did not save")),
    ).toHaveLength(1);
    expect(out.hookSpecificOutput.additionalContext).toContain("queued");
  });

  it("tells the user a fact that reads as code was not saved", async () => {
    const { fetchImpl, calls } = fake(() => json(200, recallAnswer([])));
    const out = await prompt(
      "remember: const x = require('y'); x({ a: [1] });",
      fetchImpl,
    );
    expect(out.systemMessage).toContain("skipped as code");
    expect(
      calls.filter((c) => c.method === "POST" && c.url.endsWith("/v1/memories")),
    ).toEqual([]);
  });

  it("forgets the memory a correction replaces, then stores the correction", async () => {
    const { fetchImpl, calls } = fake((c) => {
      if (c.url.endsWith("/v1/recall")) {
        return json(
          200,
          recallAnswer(
            c.space === "demo-proj"
              ? [
                  {
                    memory_id: "41",
                    text: "The gateway listens on 8080",
                    similarity_score: 0.72,
                  },
                ]
              : [],
          ),
        );
      }
      if (c.method === "DELETE") return json(200, { memory_id: "41" });
      return json(200, { memory_id: "42", was_deduplicated: false, ingested_at: "1" });
    });
    const out = await prompt(
      "Correction: the gateway listens on 9090, not 8080",
      fetchImpl,
    );
    const writes = calls.filter((c) => c.url.endsWith("/v1/memories"));
    expect(writes.map((c) => [c.method, c.space])).toEqual([
      ["DELETE", "demo-proj"],
      ["POST", "demo-proj"],
    ]);
    expect(writes[0]?.body).toEqual({ memory_id: "41", hard: false });
    expect(writes[1]?.body?.text).toBe("The gateway listens on 9090, not 8080");
    expect(out.systemMessage ?? "").not.toContain("did not save");
  });

  it("sends a personal preference to the personal space only", async () => {
    const { fetchImpl, calls } = fake((c) =>
      c.url.endsWith("/v1/recall")
        ? json(200, recallAnswer([]))
        : json(200, { memory_id: "7", was_deduplicated: false, ingested_at: "1" }),
    );
    await prompt("remember that I prefer tabs over spaces", fetchImpl);
    const stores = calls.filter(
      (c) => c.method === "POST" && c.url.endsWith("/v1/memories"),
    );
    expect(stores).toHaveLength(1);
    expect(stores[0]?.space).toMatch(/^me-/);
  });
});
