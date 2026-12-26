#!/usr/bin/env node
// @ts-check
/**
 * Entry point for every Brain hook: `node brain-hook.mjs <event>`.
 *
 * Events: session-start, prompt, stop, pre-compact, session-end, and the
 * internal distill-worker. Session hooks exit 0 and print either one
 * `hookSpecificOutput` JSON document or nothing, so a Brain that is down,
 * slow, or refusing never shows up in the session. Errors go to
 * `<plugin data>/hooks.log`.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHook } from "./events/index.mjs";
import { loadConfig } from "./runtime/index.mjs";

const event = process.argv[2] ?? "";
const probe = "BRAIN_NATIVE_OPTION_PROBE";
const mailbox = "./options.sock";

if (event === "read-options") {
  try {
    const { bin, root } = JSON.parse(await readInput(process.stdin));
    const options = await readNativeOptions(bin, root);
    process.stdout.write(JSON.stringify(options));
  } catch {
    process.exitCode = 1;
  }
} else if (process.env[probe] === "1") {
  if (event === "session-start") {
    try {
      await sendNativeOptions();
    } catch {
      process.exitCode = 1;
    }
  }
} else {
  await runSessionHook();
}

async function runSessionHook() {
  const cfg = loadConfig();

  // A foreground hook exits on its own deadline even if something hangs.
  if (event !== "distill-worker") {
    setTimeout(() => process.exit(0), cfg.timeoutMs + 800).unref();
  }

  const out = await runHook(event, process.argv[3], cfg, process.stdin);
  if (out !== "") {
    await new Promise((resolve) => process.stdout.write(out, () => resolve(undefined)));
  }
  process.exit(0);
}

/** @param {NodeJS.ReadableStream} input */
async function readInput(input) {
  let body = "";
  for await (const chunk of input) {
    body += chunk;
    if (body.length > 65536) throw new Error("Option readback exceeded its limit");
  }
  return body;
}

/** @param {string} bin @param {string} root */
async function readNativeOptions(bin, root) {
  const directory = mkdtempSync(join(tmpdir(), "brain-claude-options-"));
  const server = createServer({ pauseOnConnect: true });
  /** @type {Set<import("node:net").Socket>} */
  const sockets = new Set();
  try {
    // The socket is confined to an owner-only directory and carries one native receipt.
    process.chdir(directory);
    /** @type {unknown[]} */
    const receipts = [];
    let invalid = false;
    server.on("connection", (socket) => {
      if (sockets.size || receipts.length) {
        invalid = true;
        socket.destroy();
        return;
      }
      sockets.add(socket);
      socket.on("error", () => {
        invalid = true;
      });
      const receipt = readInput(socket)
        .then((body) => receipts.push(JSON.parse(body)))
        .catch(() => {
          invalid = true;
        });
      socket.on("close", () => {
        void receipt.then(() => sockets.delete(socket));
      });
      socket.resume();
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(mailbox, () => resolve(undefined));
    });
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !name.startsWith("CLAUDE_PLUGIN_OPTION_"),
      ),
    );
    const child = spawn(bin, ["--init-only", "--setting-sources", "user"], {
      env: {
        ...env,
        [probe]: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        DISABLE_AUTOUPDATER: "1",
      },
      stdio: "ignore",
      timeout: 8_000,
      killSignal: "SIGKILL",
    });
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (code !== 0 || invalid || sockets.size !== 0 || receipts.length !== 1) {
      throw new Error("Claude Code did not return one option receipt");
    }
    const receipt = receipts[0];
    if (
      !receipt ||
      typeof receipt !== "object" ||
      !("root" in receipt) ||
      !("options" in receipt) ||
      receipt.root !== root
    ) {
      throw new Error("Claude Code ran a different Brain plugin");
    }
    return receipt.options;
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(() => resolve(undefined)));
    rmSync(directory, { recursive: true });
  }
}

async function sendNativeOptions() {
  const root = realpathSync(process.env.CLAUDE_PLUGIN_ROOT ?? "");
  const options = Object.fromEntries(
    ["api_key", "brain_url", "brain_space", "mcp_url", "subject"].map((name) => [
      name,
      process.env[`CLAUDE_PLUGIN_OPTION_${name.toUpperCase()}`] ?? "",
    ]),
  );
  await new Promise((resolve, reject) => {
    const socket = createConnection(mailbox);
    socket.once("error", reject);
    socket.once("close", (hadError) => {
      if (!hadError) resolve(undefined);
    });
    socket.end(JSON.stringify({ root, options }));
  });
}
