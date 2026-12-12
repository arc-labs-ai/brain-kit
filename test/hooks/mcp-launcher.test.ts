import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const launcher = join(__dirname, "../../clients/claude-code/hooks/brain/mcp-server.mjs");

/**
 * Fixtures live in the work tree's scratchpad, which no repo tracks. Not under
 * the OS temp folder: the resolver treats a temp folder as no project, so a
 * project there routes to the personal space.
 */
const SCRATCH = join(__dirname, "../../../.work/scratchpad/brain-kit-fix");

let root: string;

beforeEach(() => {
  mkdirSync(SCRATCH, { recursive: true });
  root = realpathSync(mkdtempSync(join(SCRATCH, "launcher-")));
  for (const dir of ["bin", "home", "project", "data", "temp"]) {
    mkdirSync(join(root, dir));
  }
  writeFileSync(
    join(root, "bin", "npx"),
    `#!/usr/bin/env node
console.log(JSON.stringify({
  space: process.env.BRAIN_SPACE,
  scrubbed: !Object.hasOwn(process.env, "CLAUDE_PLUGIN_OPTION_BRAIN_SPACE"),
}));
`,
    { mode: 0o700 },
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function launch(option: string): { space: string; scrubbed: boolean } {
  const stdout = execFileSync(process.execPath, [launcher], {
    cwd: join(root, "home"),
    env: {
      HOME: join(root, "home"),
      PATH: [join(root, "bin"), process.env.PATH].join(delimiter),
      TMPDIR: join(root, "temp"),
      GIT_CEILING_DIRECTORIES: root,
      CLAUDE_PROJECT_DIR: join(root, "project"),
      CLAUDE_PLUGIN_DATA: join(root, "data"),
      CLAUDE_PLUGIN_OPTION_BRAIN_URL: "http://localhost:8080",
      CLAUDE_PLUGIN_OPTION_API_KEY: "fixture-key",
      CLAUDE_PLUGIN_OPTION_SUBJECT: "fixture-user",
      CLAUDE_PLUGIN_OPTION_BRAIN_SPACE: option,
    },
    encoding: "utf8",
    timeout: 5_000,
  });
  return JSON.parse(stdout);
}

it("passes the fixed space without claiming a folder mapping", () => {
  expect(launch("approved")).toEqual({ space: "approved", scrubbed: true });
  expect(readdirSync(join(root, "data"))).toEqual([]);
});

it.each([
  ["empty", ""],
  ["whitespace-only", " \t "],
])("uses project-folder routing for an %s option", (_label, option) => {
  expect(launch(option)).toEqual({
    space: expect.stringMatching(/^project-[0-9a-f]{12}$/),
    scrubbed: true,
  });
});

it("reuses the project-folder space on a second launch", () => {
  const first = launch("");
  expect(first).toEqual({
    space: expect.stringMatching(/^project-[0-9a-f]{12}$/),
    scrubbed: true,
  });
  expect(launch("")).toEqual(first);
});

it("passes the key's space inside a project of its own", () => {
  mkdirSync(join(root, "project", ".brain"));
  writeFileSync(join(root, "project", ".brain", "project"), '{"space":"approved"}');
  expect(launch("approved")).toEqual({ space: "approved", scrubbed: true });
});

it("refuses to start in a project pinned to a space the key cannot reach", () => {
  mkdirSync(join(root, "project", ".brain"));
  writeFileSync(join(root, "project", ".brain", "project"), '{"space":"elsewhere"}');
  const run = spawnSync(process.execPath, [launcher], {
    cwd: join(root, "home"),
    env: {
      HOME: join(root, "home"),
      PATH: [join(root, "bin"), process.env.PATH].join(delimiter),
      TMPDIR: join(root, "temp"),
      GIT_CEILING_DIRECTORIES: root,
      CLAUDE_PROJECT_DIR: join(root, "project"),
      CLAUDE_PLUGIN_DATA: join(root, "data"),
      CLAUDE_PLUGIN_OPTION_BRAIN_URL: "http://localhost:8080",
      CLAUDE_PLUGIN_OPTION_API_KEY: "fixture-key",
      CLAUDE_PLUGIN_OPTION_SUBJECT: "fixture-user",
      CLAUDE_PLUGIN_OPTION_BRAIN_SPACE: "approved",
    },
    encoding: "utf8",
    timeout: 5_000,
  });
  expect(run.status).toBe(1);
  expect(run.stdout).toBe("");
  expect(run.stderr).toContain(
    'pins space "elsewhere", but the key reaches only space "approved"',
  );
});
