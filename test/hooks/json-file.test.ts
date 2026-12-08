import { spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordPath } from "../../clients/claude-code/hooks/memory/files.mjs";
import { updateLedger } from "../../clients/claude-code/hooks/memory/ledger.mjs";
import {
  QueueBusyError,
  updateQueue,
} from "../../clients/claude-code/hooks/memory/queue.mjs";
import {
  LOCK_STALE_MS,
  LOCK_WAIT_MS,
  updateJsonFile,
} from "../../clients/claude-code/hooks/runtime/json-file.mjs";
import {
  recordProject,
  takePinOffer,
} from "../../clients/claude-code/hooks/runtime/registry.mjs";

const HOOKS = resolve(__dirname, "../../clients/claude-code/hooks");
const url = (rel: string) => pathToFileURL(join(HOOKS, rel)).href;

/**
 * One writer process: waits for a shared start time, then makes `count`
 * updates and reports how many it skipped because the lock stayed busy.
 */
const WORKER = `
const [mode, dataDir, id, count, startAt] = process.argv.slice(2);
const { updateJsonFile } = await import(${JSON.stringify(url("runtime/json-file.mjs"))});
const { updateLedger } = await import(${JSON.stringify(url("memory/ledger.mjs"))});
const { updateQueue } = await import(${JSON.stringify(url("memory/queue.mjs"))});
const { lookupProject, recordProject } = await import(${JSON.stringify(url("runtime/registry.mjs"))});
const wait = Number(startAt) - Date.now();
if (wait > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
let busy = 0;
for (let i = 0; i < Number(count); i++) {
  const tag = id + "-" + i;
  if (mode === "append") {
    const r = updateJsonFile(dataDir + "/list.json", (cur) => [...(cur ?? []), tag], { waitMs: 10000 });
    if (r === "busy") busy++;
  } else if (mode === "ledger") {
    if (updateLedger(dataDir, "project:x", { put: [["k-" + tag, "m-" + tag]] }) === "busy") busy++;
  } else if (mode === "queue") {
    try {
      updateQueue(dataDir, "project:x", Date.now(), { add: [{ key: "k-" + tag, text: "fact " + tag, replaces: false }] });
    } catch (e) {
      if (e.name !== "QueueBusyError") throw e;
      busy++;
    }
  } else if (mode === "registry") {
    recordProject(dataDir, "path:/w/" + tag, "s-" + tag, "local", Date.now());
    if (!lookupProject(dataDir, "path:/w/" + tag)) busy++;
  }
}
process.stdout.write(JSON.stringify({ busy }));
`;

let dataDir: string;
let workerPath: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "brain-json-file-"));
  workerPath = join(dataDir, "worker.mjs");
  writeFileSync(workerPath, WORKER);
});
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

function runWorker(mode: string, id: number, count: number, startAt: number) {
  return new Promise<{ busy: number }>((done, fail) => {
    const child = spawn(
      process.execPath,
      [workerPath, mode, dataDir, String(id), String(count), String(startAt)],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => {
      out += c;
    });
    child.stderr.on("data", (c) => {
      err += c;
    });
    child.on("error", fail);
    child.on("close", (code) => {
      if (code !== 0) fail(new Error(`worker ${id} exited ${code}: ${err}`));
      else done(JSON.parse(out));
    });
  });
}

/** Start `workers` processes that begin writing at the same instant. */
async function race(mode: string, workers: number, count: number) {
  const startAt = Date.now() + 1500;
  const results = await Promise.all(
    Array.from({ length: workers }, (_, id) => runWorker(mode, id, count, startAt)),
  );
  return results.reduce((n, r) => n + r.busy, 0);
}

/** Lock and temporary files left beside the data files. */
function leftovers(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...leftovers(p));
    else if (/\.(lock|tmp|stale)$/.test(entry.name)) out.push(p);
  }
  return out;
}

const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

describe("concurrent writers in separate processes", () => {
  it("lose no update to a locked file", async () => {
    const busy = await race("append", 8, 25);
    expect(busy).toBe(0);
    const list: string[] = json(join(dataDir, "list.json"));
    expect(list).toHaveLength(200);
    expect(new Set(list).size).toBe(200);
    expect(leftovers(dataDir)).toEqual([]);
  }, 30_000);

  it("lose no ledger entry they did not skip", async () => {
    const busy = await race("ledger", 6, 20);
    const { entries } = json(recordPath(dataDir, "ledger", "project:x"));
    expect(entries).toHaveLength(120 - busy);
    expect(new Set(entries.map((e: string[]) => e[0])).size).toBe(120 - busy);
    expect(leftovers(dataDir)).toEqual([]);
  }, 30_000);

  it("lose no queued fact they did not refuse", async () => {
    const busy = await race("queue", 4, 10);
    const { facts } = json(recordPath(dataDir, "queue", "project:x"));
    expect(facts).toHaveLength(40 - busy);
    expect(new Set(facts.map((f: { key: string }) => f.key)).size).toBe(40 - busy);
  }, 30_000);

  it("lose no registry entry they did not skip", async () => {
    const busy = await race("registry", 6, 20);
    const { projects } = json(join(dataDir, "projects.json"));
    expect(Object.keys(projects)).toHaveLength(120 - busy);
    expect(leftovers(dataDir)).toEqual([]);
  }, 30_000);
});

describe("the lock", () => {
  const holdLock = (path: string, ageMs = 0) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(`${path}.lock`, "");
    if (ageMs > 0) {
      const t = (Date.now() - ageMs) / 1000;
      utimesSync(`${path}.lock`, t, t);
    }
  };

  it("gives up within its wait when another process holds it, leaving the file as it was", () => {
    const path = join(dataDir, "f.json");
    writeFileSync(path, JSON.stringify(["before"]));
    holdLock(path);
    const started = Date.now();
    expect(updateJsonFile(path, () => ["after"])).toBe("busy");
    const waited = Date.now() - started;
    expect(waited).toBeGreaterThanOrEqual(LOCK_WAIT_MS - 5);
    expect(waited).toBeLessThan(LOCK_WAIT_MS + 150);
    expect(json(path)).toEqual(["before"]);
  });

  it("takes over a lock left by a process that died holding it", () => {
    const path = join(dataDir, "f.json");
    holdLock(path, LOCK_STALE_MS + 1000);
    expect(updateJsonFile(path, () => ["after"])).toBe("written");
    expect(json(path)).toEqual(["after"]);
    expect(leftovers(dataDir)).toEqual([]);
  });

  it("writes nothing when the change leaves the file as it is", () => {
    const path = join(dataDir, "f.json");
    expect(updateJsonFile(path, () => undefined)).toBe("unchanged");
    expect(() => readFileSync(path)).toThrow();
  });

  it("skips a ledger change it cannot lock", () => {
    const path = recordPath(dataDir, "ledger", "project:x");
    holdLock(path);
    expect(updateLedger(dataDir, "project:x", { put: [["k", "m"]] })).toBe("busy");
    expect(() => readFileSync(path)).toThrow();
  });

  it("refuses a queue change it cannot lock, so the caller keeps the facts", () => {
    holdLock(recordPath(dataDir, "queue", "project:x"));
    expect(() =>
      updateQueue(dataDir, "project:x", Date.now(), {
        add: [{ key: "k", text: "fact", replaces: false }],
      }),
    ).toThrow(QueueBusyError);
  });

  it("makes no pin offer when the registry is locked", () => {
    recordProject(dataDir, "git:/r/.git", "space-a", "remote", 1);
    holdLock(join(dataDir, "projects.json"));
    expect(takePinOffer(dataDir, "git:/r/.git")).toBe(false);
    rmSync(join(dataDir, "projects.json.lock"));
    expect(takePinOffer(dataDir, "git:/r/.git")).toBe(true);
    expect(takePinOffer(dataDir, "git:/r/.git")).toBe(false);
  });
});
