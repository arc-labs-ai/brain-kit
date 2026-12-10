#!/usr/bin/env node
// @ts-check
/**
 * The plugin's MCP server: brain-mcp on stdio, started with the same Brain,
 * key and subject the hooks use.
 *
 * The MCP child uses the configured fixed space when set, otherwise it uses
 * the project-folder resolver. The resolver uses the project containing
 * CLAUDE_PROJECT_DIR (or the working directory if unset) and falls back to the
 * user's personal space outside any project. It claims a project space for a
 * folder outside git because the MCP server may store into it.
 *
 * Without a Brain URL or key it exits 1 with the reason on stderr, which
 * Claude Code shows as the server failing to start.
 */

import { spawn } from "node:child_process";
import {
  claimProjectSpace,
  loadConfig,
  personalSpace,
  resolveProject,
  resolveSubject,
} from "../runtime/index.mjs";

/** The brain-mcp release this plugin runs; `BRAIN_MCP_PACKAGE` replaces it. */
const MCP_PACKAGE = "@brain-db/mcp@^0.4.3";

const cfg = loadConfig();
if (cfg.backendUrl === "" || cfg.apiKey === "") {
  process.stderr.write(
    `brain: ${cfg.backendUrl === "" ? "brain_url" : "api_key"} is not configured; set it in the plugin's options\n`,
  );
  process.exit(1);
}

const home = process.env.HOME || undefined;
const subject = resolveSubject(cfg.subject, { home });
let space = process.env.CLAUDE_PLUGIN_OPTION_BRAIN_SPACE;
if (!space?.trim()) {
  const project = resolveProject(
    { cwd: undefined, projectDir: process.env.CLAUDE_PROJECT_DIR || process.cwd() },
    { dataDir: cfg.dataDir, home },
  );
  space = claimProjectSpace(project, cfg.dataDir) ?? personalSpace(subject);
}

/** @type {NodeJS.ProcessEnv} */
const env = { ...process.env };
for (const name of Object.keys(env)) {
  if (name.startsWith("CLAUDE_PLUGIN_OPTION_")) delete env[name];
}
Object.assign(env, {
  BRAIN_MCP_BACKEND_URL: cfg.backendUrl,
  BRAIN_MCP_API_KEY: cfg.apiKey,
  BRAIN_SPACE: space,
  BRAIN_SUBJECT: subject,
});

const pkg = process.env.BRAIN_MCP_PACKAGE?.trim() || MCP_PACKAGE;
const windows = process.platform === "win32";
const child = spawn(windows ? "npx.cmd" : "npx", ["-y", pkg, "--stdio"], {
  stdio: "inherit",
  env,
  shell: windows,
});
for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"])) {
  process.on(signal, () => child.kill(signal));
}
child.on("error", (e) => {
  process.stderr.write(`brain: could not start ${pkg}: ${e.message}\n`);
  process.exit(1);
});
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
