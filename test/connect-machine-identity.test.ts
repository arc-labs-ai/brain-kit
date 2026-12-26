import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { type ServerResponse, createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ConnectOptions, connect } from "../src/commands/connect.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAVED_ID = "018F23B9-5B80-7000-8000-000000000001";
const ELECTED_ID = "018f23b9-5b80-7000-8000-000000000002";
const BEGIN = "/v1/connect/sessions";
const SESSION = {
  session_id: "0123456789abcdef0123456789abcdef",
  session_secret: "fixture-session-secret",
  user_code: "WXYZ-2345",
  approve_url: "http://127.0.0.1/approve",
  expires_in: 300,
};
const BIN = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
const MACHINE_ID_MODULE = new URL("../dist/connect/machine-id.js", import.meta.url).href;
const IDENTITY_WORKER = `
  const { parentPort, workerData } = require("node:worker_threads");
  async function run() {
    const { machineIdFor } = await import(workerData.moduleUrl);
    const flag = new Int32Array(workerData.barrier);
    parentPort.postMessage({ ready: true });
    if (Atomics.wait(flag, 0, 0, 5000) === "timed-out") {
      throw new Error("Timed out waiting for the identity race barrier");
    }
    parentPort.postMessage({ id: machineIdFor(workerData.home, false) });
  }
  run().catch((error) => { throw error; });
`;
type Begin = { machine: string; machine_id: string };

async function raceMachineIds(home: string): Promise<string[]> {
  const workerCount = 6;
  const flag = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const workers: Worker[] = [];
  let ready = 0;
  try {
    const results = Array.from({ length: workerCount }, () => {
      const worker = new Worker(IDENTITY_WORKER, {
        eval: true,
        workerData: {
          home,
          moduleUrl: MACHINE_ID_MODULE,
          barrier: flag.buffer,
        },
      });
      workers.push(worker);
      return new Promise<string>((resolve, reject) => {
        worker.on("message", (message) => {
          if (message.ready) {
            ready += 1;
            if (ready === workerCount) {
              Atomics.store(flag, 0, 1);
              Atomics.notify(flag, 0);
            }
          } else {
            resolve(message.id);
          }
        });
        worker.once("error", reject);
        worker.once("exit", (code) => {
          reject(
            new Error(`Identity worker exited before returning an ID (code ${code})`),
          );
        });
      });
    });
    return await Promise.all(results);
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}

function frames(status: "approved" | "denied"): string {
  return `event: ${status}\ndata: {}\n\n`;
}

function session() {
  return {
    ...SESSION,
    expires_at: new Date(Date.now() + 300_000).toISOString(),
  };
}

describe("connect machine identity", () => {
  let home: string;
  let configPath: string;
  let appPath: string;
  let options: ConnectOptions;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "connect-machine-identity-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    configPath = join(home, ".brain", "cli-config.json");
    appPath = join(home, ".cursor", "mcp.json");
    options = {
      backendUrl: "http://127.0.0.1",
      mcpUrl: undefined,
      selfHost: false,
      clients: ["cursor"],
      dryRun: false,
      noBrowser: true,
      apiKey: undefined,
      namespace: undefined,
      machine: "first display name",
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  function seed(path: string, text: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }

  function savedId(): string {
    return JSON.parse(readFileSync(configPath, "utf8")).machine_id;
  }

  function fixture(status: "approved" | "denied" = "approved", keyAccepted = false) {
    const begins: Array<{ request: Begin; saved: string | undefined }> = [];
    let claimed = false;
    const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      if (path === BEGIN) {
        const request: Begin = JSON.parse(String(init?.body));
        begins.push({
          request,
          saved: !options.dryRun && existsSync(configPath) ? savedId() : undefined,
        });
        return Response.json(session(), {
          status: 201,
          headers: { Location: `${BEGIN}/${SESSION.session_id}` },
        });
      }
      if (path === `${BEGIN}/${SESSION.session_id}/stream`) {
        return new Response(frames(status), {
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (path === `${BEGIN}/${SESSION.session_id}/claim` && status === "approved") {
        claimed = true;
        return Response.json({
          id: "key-fixture",
          api_key: "brain_fixture_key",
          namespace: "fixture",
          space: "personal",
          backend_url: options.backendUrl,
          mcp_url: `${options.backendUrl}/mcp`,
        });
      }
      if (path === `${BEGIN}/${SESSION.session_id}` && init?.method === "PATCH") {
        return Response.json({ status: "reported" });
      }
      if (path === "/v1/connect/config") {
        return Response.json({
          backend_url: options.backendUrl,
          mcp_url: `${options.backendUrl}/mcp`,
        });
      }
      if (path === "/v1/whoami" && (init?.method ?? "GET") === "GET") {
        return keyAccepted || claimed
          ? Response.json({
              namespace: "fixture",
              space: "personal",
              space_id: "018f23b9-5b80-7000-8000-000000000001",
            })
          : new Response(null, { status: 401 });
      }
      throw new Error(`Unexpected fixture request: ${path}`);
    });
    vi.stubGlobal("fetch", fetch);
    return begins;
  }

  it("saves the ID before begin and reuses it with a new display name", async () => {
    const begins = fixture();
    expect(await connect(options)).toBe(0);
    const id = savedId();
    expect(id).toMatch(UUID);
    expect(await connect({ ...options, machine: "second display name" })).toBe(0);
    expect(begins).toEqual([
      {
        request: {
          machine: options.machine,
          machine_id: id,
          clients: ["cursor"],
        },
        saved: id,
      },
      {
        request: {
          machine: "second display name",
          machine_id: id,
          clients: ["cursor"],
        },
        saved: id,
      },
    ]);
  });

  it.each([
    ["malformed JSON", "{"],
    ["a non-object root", "[]"],
    ["an invalid ID", '{"machine_id":"invalid","other":{"keep":true}}'],
    ["a missing ID", '{"other":{"keep":true}}'],
  ])("repairs %s before begin", async (_label, contents) => {
    seed(configPath, contents);
    const begins = fixture();
    expect(await connect(options)).toBe(0);
    const id = savedId();
    expect(id).toMatch(UUID);
    expect(begins[0]).toMatchObject({ request: { machine_id: id }, saved: id });
    if (contents.includes('"other"')) {
      expect(JSON.parse(readFileSync(configPath, "utf8")).other).toEqual({
        keep: true,
      });
    }
  });

  it("ignores a crash-leftover temporary file", async () => {
    const leftover = join(dirname(configPath), ".cli-config.json.brain-tmp-fixture");
    seed(leftover, "{");
    const begins = fixture();
    expect(await connect(options)).toBe(0);
    const id = savedId();
    expect(id).toMatch(UUID);
    expect(begins[0]).toMatchObject({ request: { machine_id: id }, saved: id });
    expect(readFileSync(leftover, "utf8")).toBe("{");
  });

  it.each([
    [
      "resumes a published repair",
      "{",
      JSON.stringify({ machine_id: ELECTED_ID }),
      ELECTED_ID,
    ],
    ["re-elects an invalid repair", "{", "{}", undefined],
    [
      "cleans up a stale repair",
      JSON.stringify({ machine_id: SAVED_ID }),
      JSON.stringify({ machine_id: ELECTED_ID }),
      SAVED_ID,
    ],
  ])("%s", async (_label, config, election, expected) => {
    const repairPath = `${configPath}.repair`;
    seed(configPath, config);
    seed(repairPath, election);
    const begins = fixture();
    expect(await connect(options)).toBe(0);
    const id = savedId();
    expect(id).toMatch(UUID);
    if (expected) expect(id).toBe(expected);
    expect(begins[0]).toMatchObject({ request: { machine_id: id }, saved: id });
    expect(existsSync(repairPath)).toBe(false);
  });

  it("saves a direct-key ID without beginning a session", async () => {
    const begins = fixture("approved", true);
    expect(
      await connect({
        ...options,
        apiKey: "brain_fixture_key",
        namespace: "fixture",
      }),
    ).toBe(0);
    expect(savedId()).toMatch(UUID);
    expect(begins).toEqual([]);
    expect(existsSync(appPath)).toBe(true);
  });

  it("leaves machine identity absent when a direct key is refused", async () => {
    const original = '{"mcpServers":{}}\n';
    seed(appPath, original);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const begins = fixture();

    expect(await connect({ ...options, apiKey: "brain_fixture_key" })).toBe(1);
    expect(stderr.mock.calls.flat().join("")).toContain("That key was refused.");
    expect(existsSync(dirname(configPath))).toBe(false);
    expect(readFileSync(appPath)).toEqual(Buffer.from(original));
    expect(begins).toEqual([]);
  });

  it("reports obstructed identity storage before changing the app config", async () => {
    seed(dirname(configPath), "obstruction");
    const original = '{"mcpServers":{}}\n';
    seed(appPath, original);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const begins = fixture("approved", true);
    expect(
      await connect({
        ...options,
        apiKey: "brain_fixture_key",
        namespace: "fixture",
      }),
    ).toBe(1);
    expect(stderr.mock.calls.flat().join("")).toContain(
      `Could not save machine ID at ${configPath} (ENOTDIR)`,
    );
    expect(readFileSync(appPath, "utf8")).toBe(original);
    expect(begins).toEqual([]);
  });

  it.each([
    ["a saved ID", JSON.stringify({ machine_id: SAVED_ID })],
    ["no config", undefined],
    ["an invalid ID", '{"machine_id":"invalid"}\n'],
  ])("keeps the home unchanged on a dry run with %s", async (_label, contents) => {
    if (contents !== undefined) seed(configPath, contents);
    options.dryRun = true;
    const begins = fixture();
    expect(await connect(options)).toBe(0);
    expect(begins).toEqual([]);
    if (contents === undefined) {
      expect(existsSync(dirname(configPath))).toBe(false);
    } else {
      expect(readFileSync(configPath, "utf8")).toBe(contents);
    }
    expect(existsSync(appPath)).toBe(false);
  });

  it("reports that denial leaves app configuration unchanged", async () => {
    const original = '{"mcpServers":{}}\n';
    seed(appPath, original);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    fixture("denied");
    expect(await connect(options)).toBe(1);
    expect(stderr.mock.calls.flat().join("")).toContain(
      "No key was created and no app configuration changed.",
    );
    expect(savedId()).toMatch(UUID);
    expect(readFileSync(appPath, "utf8")).toBe(original);
  });

  it("reports that a failed begin leaves app configuration unchanged", async () => {
    const original = '{"mcpServers":{}}\n';
    seed(appPath, original);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    let idAtBegin: string | undefined;
    const fetch = vi.fn(async (_input: URL | string) => {
      idAtBegin = savedId();
      return new Response(null, { status: 500 });
    });
    vi.stubGlobal("fetch", fetch);

    expect(await connect(options)).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(new URL(fetch.mock.calls[0][0]).pathname).toBe(BEGIN);
    const output = stderr.mock.calls.flat().join("");
    expect(output).toContain("No app configuration changed.");
    expect(output).not.toContain("Nothing on this machine was changed.");
    expect(savedId()).toMatch(UUID);
    expect(idAtBegin).toBe(savedId());
    expect(readFileSync(appPath, "utf8")).toBe(original);
  });

  it.each(["missing", "corrupt"])(
    "publishes one UUID with barrier-released workers starting with %s config",
    async (state) => {
      const divergentRounds: number[] = [];
      for (let round = 1; round <= 6; round += 1) {
        const raceHome = mkdtempSync(join(tmpdir(), "connect-identity-race-"));
        const path = join(raceHome, ".brain", "cli-config.json");
        try {
          if (state === "corrupt") {
            seed(path, '{"machine_id":"invalid","other":{"keep":true}}');
          }
          const ids = await raceMachineIds(raceHome);
          const config = JSON.parse(readFileSync(path, "utf8"));
          expect(config.machine_id).toMatch(UUID);
          if (!ids.every((id) => id === config.machine_id)) divergentRounds.push(round);
          expect(existsSync(`${path}.repair`)).toBe(false);
          if (state === "corrupt") expect(config.other).toEqual({ keep: true });
        } finally {
          rmSync(raceHome, { recursive: true, force: true });
        }
      }
      expect(divergentRounds, "rounds with IDs differing from the saved UUID").toEqual(
        [],
      );
    },
    10_000,
  );

  it.each(["missing", "corrupt"])(
    "uses one UUID when two CLI processes start with %s config",
    async (state) => {
      if (state === "corrupt") seed(configPath, "{");
      const begins: Begin[] = [];
      const waiting: ServerResponse[] = [];
      const server = createServer((request, response) => {
        if (request.method === "POST" && request.url === BEGIN) {
          request.setEncoding("utf8");
          let body = "";
          request.on("data", (chunk) => {
            body += chunk;
          });
          request.on("end", () => {
            begins.push(JSON.parse(body));
            waiting.push(response);
            if (waiting.length === 2) {
              for (const pending of waiting) {
                pending.writeHead(201, {
                  "content-type": "application/json",
                  Location: `${BEGIN}/${SESSION.session_id}`,
                });
                pending.end(JSON.stringify(session()));
              }
            }
          });
        } else if (request.url === `${BEGIN}/${SESSION.session_id}/stream`) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.end(frames("denied"));
        } else {
          response.writeHead(404).end();
        }
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      try {
        const address = server.address();
        if (!address || typeof address === "string")
          throw new Error("Missing TCP address");
        const backend = `http://127.0.0.1:${address.port}`;
        const results = await Promise.all(
          ["one", "two"].map(
            (machine) =>
              new Promise((resolve) => {
                execFile(
                  process.execPath,
                  [
                    BIN,
                    "connect",
                    "--backend",
                    backend,
                    "--no-browser",
                    "--client",
                    "cursor",
                    "--machine",
                    machine,
                  ],
                  {
                    env: { ...process.env, HOME: home, USERPROFILE: home },
                    timeout: 5_000,
                  },
                  (error, _stdout, stderr) => resolve({ code: error?.code, stderr }),
                );
              }),
          ),
        );
        expect(results).toEqual([
          {
            code: 1,
            stderr: expect.stringContaining("Declined in the browser."),
          },
          {
            code: 1,
            stderr: expect.stringContaining("Declined in the browser."),
          },
        ]);
        const id = savedId();
        expect(id).toMatch(UUID);
        expect(begins.sort((a, b) => a.machine.localeCompare(b.machine))).toMatchObject([
          { machine: "one", machine_id: id },
          { machine: "two", machine_id: id },
        ]);
        expect(existsSync(appPath)).toBe(false);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      }
    },
    10_000,
  );
});
