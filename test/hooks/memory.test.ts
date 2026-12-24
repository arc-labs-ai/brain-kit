import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DUPLICATE_SCORE,
  MAX_QUEUED,
  SUPERSEDE_SCORE,
  WINDOW_CHARS,
  buildDistillPrompt,
  captureFacts,
  classifyFact,
  echoOf,
  isConvention,
  ledgerLookup,
  parseFacts,
  readQueue,
  rememberIntent,
  retryQueued,
  spaceFactKey,
  splitSpaceTag,
  windowEnds,
} from "../../clients/claude-code/hooks/memory/index.mjs";
import { silentLogger } from "../../clients/claude-code/hooks/runtime/index.mjs";

type Hit = { memory_id: string; text: string; similarity_score?: number };
type Space = "project" | "personal";
type Op = { op: "recall" | "store" | "forget"; arg: string; space: Space };

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "brain-memory-"));
});
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

class Failure extends Error {
  constructor(
    message: string,
    public status?: number,
    public code?: string,
  ) {
    super(message);
  }
}

/** A fake Brain client: one in-memory list of memories per space. */
function fakeClient(
  opts: {
    hits?: (query: string, space: Space) => Hit[];
    storeError?: () => Error | undefined;
    recallError?: () => Error | undefined;
    withForget?: boolean;
  } = {},
) {
  const ops: Op[] = [];
  let next = 100;
  const client = {
    async recall(query: string, _max: number, o: { space: Space }) {
      ops.push({ op: "recall", arg: query, space: o.space });
      const e = opts.recallError?.();
      if (e) throw e;
      return { hits: opts.hits?.(query, o.space) ?? [] };
    },
    async store(text: string, _key: string, o: { space: Space }) {
      ops.push({ op: "store", arg: text, space: o.space });
      const e = opts.storeError?.();
      if (e) throw e;
      return { memory_id: String(next++) };
    },
    ...(opts.withForget === false
      ? {}
      : {
          async forget(id: string, o: { space: Space }) {
            ops.push({ op: "forget", arg: id, space: o.space });
          },
        }),
  };
  return { client, ops };
}

const targets = { project: "project:demo", personal: "personal:me" };
const ctx = (recalled: Array<{ id: string; text: string }> = [], now = 1_000_000) => ({
  dataDir,
  targets,
  now,
  recalled,
  log: silentLogger,
});
const fact = (text: string, space: Space = "project", replaces = false) => ({
  text,
  space,
  replaces,
});

describe("classifyFact", () => {
  it.each([
    "I prefer tabs over spaces",
    "The user prefers concise answers without a summary at the end",
    "User likes commit messages in the imperative mood",
    "My editor is Helix and my shell is fish",
    "Always answer in British English",
  ])("puts %j in the personal space", (text) => {
    expect(classifyFact(text)).toBe("personal");
  });

  it.each([
    "The gateway listens on port 8080",
    "We decided to drop the inner .env file",
    "The user prefers that this repo uses pnpm",
    "I prefer the retry logic in client.mjs to stay small",
    "Always run shellcheck before committing",
    "Use vitest for unit tests",
    "The thesis argues that recall degrades past 10k memories",
  ])("keeps %j in the project space (project-specific or unclear)", (text) => {
    expect(classifyFact(text)).toBe("project");
  });

  it("honours a distiller tag over the text and classifies an untagged bullet", () => {
    expect(splitSpaceTag("[personal] Prefers dark mode")).toEqual({
      text: "Prefers dark mode",
      space: "personal",
    });
    expect(splitSpaceTag("[project] I prefer tabs")).toEqual({
      text: "I prefer tabs",
      space: "project",
    });
    expect(splitSpaceTag("I prefer tabs over spaces").space).toBe("personal");
    expect(splitSpaceTag("The cache is per shard").space).toBe("project");
  });
});

describe("isConvention", () => {
  it("knows a rule, a tool or a command from a claim about the code", () => {
    for (const rule of [
      "Team-tasks must use pnpm, never npm, because CI rejects package-lock.json.",
      "The team-tasks test command is pnpm test.",
      "Team-tasks errors must use httpError() with SCREAMING_SNAKE codes.",
      "Format Rust with cargo fmt before committing.",
      "Our lint rules forbid default exports.",
    ]) {
      expect(isConvention(rule), rule).toBe(true);
    }
    for (const claim of [
      "Team-tasks implements PATCH /tasks/:id/status in src/routes/tasks.ts using TaskStore.update.",
      "Team-tasks has an unfixed bug where ?assignee=Sam returns nothing.",
      "Team-tasks stores tasks in an append-only JSONL file rather than SQLite.",
      "For status changes, allow direct transitions because no restrictions were requested.",
      "Make the board refresh every minute; it just polls the store.",
    ]) {
      expect(isConvention(claim), claim).toBe(false);
    }
  });
});

describe("rememberIntent", () => {
  it.each([
    ["remember that the staging DB is on port 5442", "The staging DB is on port 5442"],
    ["Please remember: we deploy only to staging", "We deploy only to staging"],
    ["remember to bump the plugin version", "Remember to bump the plugin version"],
    ["From now on, use pnpm in the web repo.", "From now on, use pnpm in the web repo."],
  ])("finds the fact in %j", (prompt, text) => {
    expect(rememberIntent(prompt).map((f) => f.text)).toEqual([text]);
  });

  it.each([
    "Correction: the gateway listens on 9090, not 8080",
    "remember that we moved from jest to vitest",
    "remember the gateway now listens on 9090",
    "remember we no longer use the inner .env file",
    "remember we use pnpm instead of npm",
    "remember we do not use jest anymore",
  ])("marks %j as replacing an earlier fact", (prompt) => {
    const [f] = rememberIntent(prompt);
    expect(f?.replaces).toBe(true);
  });

  it.each([
    "remember that the staging DB is on port 5442",
    "remember to not add any more logs",
    "From now on, use pnpm in the web repo.",
  ])("does not mark %j as replacing", (prompt) => {
    expect(rememberIntent(prompt)[0]?.replaces).toBe(false);
  });

  it("classifies each remembered fact", () => {
    expect(rememberIntent("remember that I prefer tabs over spaces")[0]?.space).toBe(
      "personal",
    );
    expect(rememberIntent("remember the gateway listens on 8080")[0]?.space).toBe(
      "project",
    );
  });
});

describe("distiller windows and prompt", () => {
  it("covers the whole conversation in windows that end at line breaks", () => {
    const line = `User: ${"x".repeat(1990)}`;
    const text = Array.from({ length: 60 }, () => line).join("\n");
    const ends = windowEnds(text);
    expect(ends.length).toBeGreaterThanOrEqual(Math.ceil(text.length / WINDOW_CHARS));
    let start = 0;
    let covered = "";
    for (const end of ends) {
      const window = text.slice(start, end);
      expect(window.length).toBeLessThanOrEqual(WINDOW_CHARS);
      covered += (covered ? "\n" : "") + window;
      start = text[end] === "\n" ? end + 1 : end;
    }
    expect(covered).toBe(text);
  });

  it("cuts a window with no line break at the limit", () => {
    expect(windowEnds("a".repeat(25), 10)).toEqual([10, 20, 25]);
  });

  it("asks for any kind of work, a space per fact, and not to restate known memories", () => {
    const prompt = buildDistillPrompt("notes", "User: hi", [
      "[project:x] The draft targets CS undergrads",
    ]);
    expect(prompt).not.toContain("coding session");
    expect(prompt).toMatch(/research/);
    expect(prompt).toMatch(/writing/);
    expect(prompt).toContain("[personal]");
    expect(prompt).toContain("- The draft targets CS undergrads");
    expect(prompt).not.toContain("[project:x]");
  });

  it("asks for facts that stay true in a fresh checkout, never the session's own change", () => {
    const prompt = buildDistillPrompt("notes", "User: hi");
    expect(prompt).not.toMatch(/command\s+verified to work/);
    expect(prompt).not.toMatch(/a fix and its root/);
    expect(prompt).toMatch(
      /Never output this session's own change, a task status or a run's result \("fixed",\s+"tests passed"\)/,
    );
  });

  it("parses tagged bullets into facts with their space", () => {
    const facts = parseFacts(
      "- [personal] The user prefers short answers.\n- [project] The gateway listens on 8080.\n- The cache is sharded per core.\n- [project] Deploys now run on Thursday instead of Tuesday.\nNONE",
    );
    expect(facts).toEqual([
      { text: "The user prefers short answers.", space: "personal", replaces: false },
      { text: "The gateway listens on 8080.", space: "project", replaces: false },
      { text: "The cache is sharded per core.", space: "project", replaces: false },
      {
        text: "Deploys now run on Thursday instead of Tuesday.",
        space: "project",
        replaces: true,
      },
    ]);
  });
});

describe("echoOf", () => {
  const recalled = [
    {
      id: "158456325029105417414368100352",
      text: "[project:x] The local gateway listens on port 8080",
    },
  ];
  it("finds a fact that cites a recalled id or restates its words", () => {
    expect(
      echoOf("Per memory 158456325029105417414368100352, use 8080", recalled),
    ).toBeDefined();
    expect(echoOf("The gateway listens locally on port 8080.", recalled)).toBeDefined();
  });
  it("keeps a fact that adds to or changes what was recalled", () => {
    expect(
      echoOf("The local gateway listens on 8080 and metadata on 8082", recalled),
    ).toBeUndefined();
    expect(echoOf("Billing is owned by the payments team", recalled)).toBeUndefined();
  });
});

describe("captureFacts", () => {
  it("stores each fact in its own space, then knows it on a later session", async () => {
    const { client, ops } = fakeClient();
    const first = await captureFacts(
      client,
      [
        fact("The gateway listens on port 8080"),
        fact("I prefer tabs over spaces", "personal"),
      ],
      ctx(),
    );
    expect(first.results.map((r) => [r.outcome, r.space])).toEqual([
      ["stored", "project"],
      ["stored", "personal"],
    ]);
    expect(ops.filter((o) => o.op === "store").map((o) => o.space)).toEqual([
      "project",
      "personal",
    ]);
    // A later session (resume, fork) with differently spaced text.
    const again = await captureFacts(
      client,
      [fact("the gateway  listens on port 8080.")],
      ctx(),
    );
    expect(again.results[0]?.outcome).toBe("known");
    expect(ops.filter((o) => o.op === "store")).toHaveLength(2);
  });

  it("keys the ledger per space, so the same text in another space is new", () => {
    expect(spaceFactKey("project:a", "X is y")).not.toBe(
      spaceFactKey("personal:me", "X is y"),
    );
    expect(spaceFactKey("project:a", "X is y")).toBe(
      spaceFactKey("project:a", "x  is y."),
    );
    expect(spaceFactKey("project:a", "X")).toMatch(/^brain-hooks-[0-9a-f]{40}$/);
  });

  it("skips a near-duplicate found by recall in the same space, at the measured threshold", async () => {
    const { client, ops } = fakeClient({
      hits: (_q, space) =>
        space === "project"
          ? [
              { memory_id: "7", text: "other", similarity_score: 0.3 },
              {
                memory_id: "9",
                text: "The gateway is on 8080",
                similarity_score: DUPLICATE_SCORE,
              },
            ]
          : [],
    });
    const { results } = await captureFacts(
      client,
      [fact("The gateway listens on 8080")],
      ctx(),
    );
    expect(results[0]).toMatchObject({ outcome: "duplicate", memoryId: "9" });
    expect(ops.some((o) => o.op === "store")).toBe(false);
    expect(ops[0]).toMatchObject({ op: "recall", space: "project" });
    expect(ledgerLookup(dataDir, targets.project, results[0]?.key as string)).toBe("9");
  });

  it("stores a fact whose closest memory is only related", async () => {
    const { client } = fakeClient({
      hits: () => [{ memory_id: "9", text: "related", similarity_score: 0.72 }],
    });
    const { results } = await captureFacts(
      client,
      [fact("The gateway listens on 9090")],
      ctx(),
    );
    expect(results[0]?.outcome).toBe("stored");
  });

  it("drops a distilled fact that echoes a memory the session was shown", async () => {
    const { client, ops } = fakeClient();
    const { results } = await captureFacts(
      client,
      [fact("The local gateway listens on port 8080.")],
      ctx([{ id: "5", text: "The local gateway listens on port 8080" }]),
    );
    expect(results[0]).toMatchObject({ outcome: "echo", memoryId: "5" });
    expect(ops).toEqual([]);
  });

  it("forgets the superseded memory, then stores the replacement", async () => {
    const { client, ops } = fakeClient({
      hits: () => [
        {
          memory_id: "41",
          text: "We use jest",
          similarity_score: SUPERSEDE_SCORE + 0.07,
        },
      ],
    });
    const { results } = await captureFacts(
      client,
      [fact("We moved from jest to vitest", "project", true)],
      ctx(),
    );
    expect(ops.map((o) => o.op)).toEqual(["recall", "forget", "store"]);
    expect(ops[1]).toMatchObject({ arg: "41", space: "project" });
    expect(results[0]).toMatchObject({ outcome: "stored", replaced: "41" });
  });

  it("replaces a memory that scores as high as a paraphrase when only a value changed", async () => {
    // Measured: one changed word scored 0.968, above a paraphrase at 0.950.
    const { client, ops } = fakeClient({
      hits: () => [
        {
          memory_id: "41",
          text: "The cluster deploys every Tuesday",
          similarity_score: 0.968,
        },
      ],
    });
    const { results } = await captureFacts(
      client,
      [
        fact(
          "The cluster now deploys every Thursday instead of Tuesday",
          "project",
          true,
        ),
      ],
      ctx(),
    );
    expect(ops.map((o) => o.op)).toEqual(["recall", "forget", "store"]);
    expect(results[0]).toMatchObject({ outcome: "stored", replaced: "41" });
  });

  it("treats a correction already stored word for word as a duplicate", async () => {
    const { client, ops } = fakeClient({
      hits: () => [
        {
          memory_id: "42",
          text: "[project:x] We moved from jest to vitest.",
          similarity_score: 0.99,
        },
      ],
    });
    const { results } = await captureFacts(
      client,
      [fact("we moved from jest to vitest", "project", true)],
      ctx(),
    );
    expect(results[0]).toMatchObject({ outcome: "duplicate", memoryId: "42" });
    expect(ops.map((o) => o.op)).toEqual(["recall"]);
  });

  it("forgets nothing when no memory is close enough to be the one replaced", async () => {
    const { client, ops } = fakeClient({
      hits: () => [{ memory_id: "41", text: "unrelated", similarity_score: 0.55 }],
    });
    await captureFacts(
      client,
      [fact("We moved from jest to vitest", "project", true)],
      ctx(),
    );
    expect(ops.map((o) => o.op)).toEqual(["recall", "store"]);
  });

  it("stores a replacement and keeps the old memory when the client cannot forget", async () => {
    const { client, ops } = fakeClient({
      withForget: false,
      hits: () => [{ memory_id: "41", text: "We use jest", similarity_score: 0.72 }],
    });
    const { results } = await captureFacts(
      client,
      [fact("We moved from jest to vitest", "project", true)],
      ctx(),
    );
    expect(ops.map((o) => o.op)).toEqual(["recall", "store"]);
    expect(results[0]?.replaced).toBeUndefined();
  });

  it("queues every fact, redacted, once Brain is down, and calls it only once", async () => {
    const { client, ops } = fakeClient({
      recallError: () => new Failure("/v1/recall: 503 down", 503),
    });
    const { results } = await captureFacts(
      client,
      [
        fact("The admin password is hunter2 on staging"),
        fact("I prefer tabs over spaces", "personal"),
      ],
      ctx(),
    );
    expect(results.map((r) => r.outcome)).toEqual(["queued", "queued"]);
    expect(ops).toHaveLength(1);
    const project = readQueue(dataDir, targets.project, 1_000_000);
    expect(project.map((f) => f.text)).toEqual([
      "The admin password is [REDACTED] on staging",
    ]);
    expect(readQueue(dataDir, targets.personal, 1_000_000)).toHaveLength(1);
    const files = readdirSync(join(dataDir, "memory", "queue"));
    for (const f of files) {
      expect(readFileSync(join(dataDir, "memory", "queue", f), "utf8")).not.toContain(
        "hunter2",
      );
    }
  });

  it("does not retry a fact Brain refused as invalid", async () => {
    const { client } = fakeClient({
      storeError: () => new Failure("/v1/memories: 422 too long", 422),
    });
    const { results } = await captureFacts(
      client,
      [fact("A fact Brain refuses outright")],
      ctx(),
    );
    expect(results[0]?.outcome).toBe("rejected");
    expect(readQueue(dataDir, targets.project, 1_000_000)).toEqual([]);
  });

  it("refuses project facts when the session has no project space", async () => {
    const { client, ops } = fakeClient();
    const { results } = await captureFacts(
      client,
      [
        fact("The gateway listens on 8080"),
        fact("I prefer tabs over spaces", "personal"),
      ],
      { ...ctx(), targets: { project: undefined, personal: "personal:me" } },
    );
    expect(results.map((r) => r.outcome)).toEqual(["rejected", "stored"]);
    expect(ops.filter((o) => o.op === "store").map((o) => o.space)).toEqual(["personal"]);
  });

  it("bounds the retry queue and drops the oldest facts first", async () => {
    const { client } = fakeClient({ storeError: () => new Failure("down", 503) });
    for (let i = 0; i < MAX_QUEUED + 5; i++) {
      await captureFacts(
        client,
        [fact(`Queued fact number ${i} for the bound`)],
        ctx([], 1_000 + i),
      );
    }
    const queued = readQueue(dataDir, targets.project, 2_000);
    expect(queued).toHaveLength(MAX_QUEUED);
    expect(queued[0]?.text).toBe("Queued fact number 5 for the bound");
    expect(queued.at(-1)?.text).toBe(
      `Queued fact number ${MAX_QUEUED + 4} for the bound`,
    );
  });

  it("retries queued facts into their spaces and empties the queue", async () => {
    let down = true;
    const { client, ops } = fakeClient({
      storeError: () => (down ? new Failure("down", 503) : undefined),
    });
    await captureFacts(
      client,
      [
        fact("The gateway listens on 8080"),
        fact("I prefer tabs over spaces", "personal"),
      ],
      ctx(),
    );
    down = false;
    const retried = await retryQueued(client, ctx());
    expect(retried.map((r) => [r.outcome, r.space])).toEqual([
      ["stored", "project"],
      ["stored", "personal"],
    ]);
    expect(
      ops
        .filter((o) => o.op === "store")
        .slice(-2)
        .map((o) => o.space),
    ).toEqual(["project", "personal"]);
    expect(readQueue(dataDir, targets.project, 1_000_000)).toEqual([]);
    expect(readQueue(dataDir, targets.personal, 1_000_000)).toEqual([]);
  });
});
