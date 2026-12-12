#!/usr/bin/env node
// @ts-check
/**
 * `node pin.mjs <plugin data dir> [dir]`: pin the project containing `dir`
 * (default `CLAUDE_PROJECT_DIR`, else the working directory) to the space the
 * hooks use for it now: the space a space key is bound to when the
 * `brain_space` option is set, else the one in the registry in the plugin's
 * data dir. It writes `.brain/project` at the project's root (the git
 * worktree root, or the folder itself). Commit the file to share the space
 * with a team.
 *
 * Refuses outside a project (home, `/`, temp folders) and leaves an existing
 * pin as it is. Prints one line saying what it did; exits 1 when it did
 * nothing.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  PIN_FILE,
  claimProjectSpace,
  loadConfig,
  resolveProject,
} from "../runtime/index.mjs";

const cfg = loadConfig();
const dataDir = process.argv[2]?.trim() || cfg.dataDir;
const target = resolve(
  process.argv[3]?.trim() || process.env.CLAUDE_PROJECT_DIR || process.cwd(),
);
const project = resolveProject(
  { cwd: target, projectDir: undefined },
  { dataDir, home: process.env.HOME || undefined },
);

if (project.kind === "none") {
  process.stdout.write(
    `${target} is not a project (home, / or a temp folder); nothing pinned\n`,
  );
  process.exit(1);
}
if (project.source === "pin") {
  process.stdout.write(
    `already pinned to "${project.space}" by ${join(project.root ?? target, PIN_FILE)}\n`,
  );
  process.exit(1);
}
const space = cfg.space ?? claimProjectSpace(project, dataDir);
const root = project.root ?? target;
const file = join(root, PIN_FILE);
if (space === undefined || existsSync(file)) {
  process.stdout.write(
    `${file} exists but names no valid space; fix or remove it first\n`,
  );
  process.exit(1);
}
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, `${JSON.stringify({ space })}\n`);
process.stdout.write(
  `pinned ${root} to space "${space}" in ${file}; commit it to share\n`,
);
