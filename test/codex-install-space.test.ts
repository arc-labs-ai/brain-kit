import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { getStaticTOMLValue, parseTOML } from "toml-eslint-parser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledSkillsDir, detect, install, targetById } from "../src/clients/index.js";
import { BRAIN_INSTRUCTIONS } from "../src/clients/instructions.js";
import type { RemoteSpec } from "../src/clients/targets.js";
import { connect } from "../src/commands/connect.js";
import { disconnect } from "../src/commands/disconnect.js";

const subjectHeaderName = "X-Brain-Subject";
const subjectHeader = { [subjectHeaderName]: "user" };
const key = "brain_sk_codex_fixture";
const remote: RemoteSpec = {
  transport: "http",
  name: "brain",
  url: "https://mcp.example.test/mcp",
  backendUrl: "https://api.example.test",
  apiKey: key,
};
const fixed = { ...remote, space: "approved" };
const original = Buffer.from('# keep formatting\nprofile = "default"\n');

function codexTarget() {
  const target = targetById("codex");
  if (!target) throw new Error("Codex target missing");
  return target;
}

function seedConfig(path: string, contents: string | Buffer = original) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}

function brainEntry(path: string) {
  const { tools: _tools, ...entry } = getStaticTOMLValue(
    parseTOML(readFileSync(path, "utf8")),
  ).mcp_servers.brain;
  return entry;
}

describe.skipIf(process.platform === "win32")("Codex install", () => {
  let home: string;
  let bin: string;
  let probeLog: string;
  let path: string;

  beforeEach(() => {
    home = mkdtempSync(join(process.env.SCRATCH || tmpdir(), "codex-install-"));
    const binDir = join(home, "bin");
    mkdirSync(binDir);
    bin = join(binDir, "codex");
    probeLog = join(home, "probe.log");
    path = join(home, ".codex", "config.toml");
    vi.stubEnv("HOME", home);
    vi.stubEnv("CODEX_HOME", undefined);
    vi.stubEnv("PATH", binDir);
    vi.stubEnv("CODEX_FIXTURE_LOG", probeLog);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  function connectFixture() {
    vi.stubGlobal("fetch", async (input: string | URL) => {
      switch (new URL(input).pathname) {
        case "/v1/connect/config":
          return Response.json({ backend_url: remote.backendUrl, mcp_url: remote.url });
        case "/v1/whoami":
          return Response.json({
            namespace: "fixture",
            space: fixed.space,
            space_id: "018f23b9-5b80-7000-8000-000000000001",
          });
        default:
          throw new Error("Unexpected connect fixture request");
      }
    });
    launcher("codex-cli 1.0.0");
    return () =>
      connect({
        apiKey: key,
        backendUrl: remote.backendUrl,
        clients: ["codex"],
        dryRun: false,
        machine: "fixture",
        mcpUrl: undefined,
        namespace: undefined,
        noBrowser: true,
        selfHost: false,
      });
  }

  function expectSkills() {
    const source = bundledSkillsDir();
    const names = readdirSync(source).filter((name) =>
      existsSync(join(source, name, "SKILL.md")),
    );
    expect(names).toContain("brain-memory");
    for (const name of names) {
      const skill = join(name, "SKILL.md");
      const installed = readFileSync(join(home, ".agents", "skills", skill), "utf8");
      expect(installed).toBe(readFileSync(join(source, skill), "utf8"));
      expect(installed).toMatch(/^---\r?\nname: brain-/);
      expect(installed).toMatch(/^description: \S/m);
    }
  }

  it.each([false, true])(
    "installs, retains and removes the default subject with custom home=%s",
    async (custom) => {
      const profile = custom ? join(home, "custom-codex") : dirname(path);
      if (custom) vi.stubEnv("CODEX_HOME", profile);
      const config = join(profile, "config.toml");
      const instructions = join(profile, "AGENTS.md");
      const userSkill = join(home, ".agents", "skills", "my-skill", "SKILL.md");
      if (custom) {
        seedConfig(config);
        seedConfig(instructions, "# Keep my instructions\n\n\n");
      }
      seedConfig(userSkill, "My skill");
      const runConnect = connectFixture();

      expect(await runConnect()).toBe(0);
      expect(brainEntry(config)).toEqual({
        url: remote.url,
        http_headers: {
          ...subjectHeader,
          Authorization: `Bearer ${key}`,
          "X-Brain-Space": fixed.space,
        },
      });
      const installedConfig = readFileSync(config, "utf8");
      const installedInstructions = readFileSync(instructions, "utf8");
      expect(installedInstructions).toBe(
        `${(custom ? "# Keep my instructions\n\n\n" : "") + BRAIN_INSTRUCTIONS}\n`,
      );
      if (custom) {
        expect(installedConfig.startsWith(original.toString())).toBe(true);
        expect(existsSync(path)).toBe(false);
      }
      expectSkills();

      expect(await runConnect()).toBe(0);
      expect(readFileSync(config, "utf8")).toBe(installedConfig);
      expect(readFileSync(instructions, "utf8")).toBe(installedInstructions);
      expect(readFileSync(userSkill, "utf8")).toBe("My skill");
      expectSkills();

      writeFileSync(
        bin,
        String.raw`#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const [area, action, name] = process.argv.slice(2);
if (area !== "mcp" || action !== "remove" || name !== "brain") process.exit(2);
const config = path.join(process.env.CODEX_HOME || path.join(process.env.HOME, ".codex"), "config.toml");
const contents = fs.readFileSync(config, "utf8");
fs.writeFileSync(config, contents.split(/^\[mcp_servers\.brain\]/m)[0]);
`,
        { mode: 0o700 },
      );
      expect(
        await disconnect({
          clients: ["codex"],
          keepSkills: false,
          dryRun: false,
          apiKey: undefined,
          backendUrl: undefined,
          keepKey: true,
        }),
      ).toBe(0);
      const remaining = readFileSync(config, "utf8");
      expect(getStaticTOMLValue(parseTOML(remaining)).mcp_servers?.brain).toBeUndefined();
      expect(remaining).not.toContain(subjectHeaderName);
      if (custom) expect(remaining).toBe(original.toString());
    },
  );

  it.each(["skills", "instructions"])(
    "reports blocked %s and repairs on rerun",
    async (blocked) => {
      const instructions = join(dirname(path), "AGENTS.md");
      const obstruction =
        blocked === "skills" ? join(home, ".agents", "skills") : instructions;
      if (blocked === "skills") seedConfig(obstruction);
      else mkdirSync(obstruction, { recursive: true });
      let output = "";
      vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
        output += stripVTControlCharacters(String(chunk));
        return true;
      });
      const runConnect = connectFixture();
      expect(await runConnect()).toBe(1);
      expect(output).toMatch(
        blocked === "skills"
          ? /✗ Codex CLI — skills: brain-memory[^\n]*\b(?:EEXIST|ENOTDIR)\b/
          : /✗ Codex CLI — instructions[^\n]*\bEISDIR\b/,
      );
      expect(brainEntry(path).http_headers["X-Brain-Space"]).toBe(fixed.space);
      if (blocked === "skills") expect(readFileSync(obstruction)).toEqual(original);

      rmSync(obstruction, { recursive: true });
      expect(await runConnect()).toBe(0);
      expectSkills();
      expect(readFileSync(instructions, "utf8")).toBe(`${BRAIN_INSTRUCTIONS}\n`);
    },
  );

  function launcher(stdout: string, status = 0) {
    writeFileSync(
      bin,
      `#!/bin/sh
printf '%s\\n' "$*" >> "$CODEX_FIXTURE_LOG"
[ "$#" -eq 1 ] && [ "$1" = "--version" ] || exit 126
printf '%s\\n' '${stdout}'
exit ${status}
`,
      { mode: 0o700 },
    );
  }

  function expectFailure(detail: string) {
    const result = install(codexTarget(), fixed, false);
    expect(result.client.label).toBe("Codex CLI");
    expect(result.status).toBe("failed");
    expect(result.detail).toContain(detail);
    expect(result.detail).not.toContain(key);
    return result.detail;
  }

  it.each([
    ["  codex-cli 0.47.0  ", 0, "remote over HTTP"],
    ["codex-cli 1.0.0", 0, "remote over HTTP"],
    ["codex-cli 0.46.0", 0, "local stdio"],
    ["codex-cli 0.47.0-beta", 0, "local stdio"],
    ["unrecognized Codex build", 0, "local stdio"],
    ["codex-cli 0.47.0", 1, "local stdio"],
  ])(
    "uses %s (exit %i) to select and clear routing over %s",
    (version, status, transport) => {
      launcher(version, status);
      const target = codexTarget();

      expect(install(target, fixed, false)).toMatchObject({
        status: "configured",
        detail: `configured ${path} — ${transport}`,
      });
      const headers = { Authorization: `Bearer ${key}`, ...subjectHeader };
      const env = { BRAIN_MCP_BACKEND_URL: remote.backendUrl, BRAIN_MCP_API_KEY: key };
      if (transport === "remote over HTTP") {
        expect(brainEntry(path)).toEqual({
          url: remote.url,
          http_headers: { ...headers, "X-Brain-Space": fixed.space },
        });
      } else {
        expect(brainEntry(path)).toEqual({
          command: "npx",
          args: ["-y", expect.stringMatching(/^@brain-db\/mcp@/), "--stdio"],
          env: { ...env, BRAIN_SPACE: fixed.space },
        });
      }
      expect(statSync(path).mode & 0o777).toBe(0o600);

      expect(install(target, remote, false).status).toBe("configured");
      if (transport === "remote over HTTP") {
        expect(brainEntry(path)).toEqual({ url: remote.url, http_headers: headers });
      } else {
        expect(brainEntry(path)).toEqual({
          command: "npx",
          args: ["-y", expect.stringMatching(/^@brain-db\/mcp@/), "--stdio"],
          env,
        });
      }
      expect(readFileSync(probeLog, "utf8")).toBe("--version\n--version\n");
    },
  );

  it("uses CODEX_HOME for detection evidence and installation", () => {
    const override = join(home, "custom-codex");
    vi.stubEnv("CODEX_HOME", override);
    mkdirSync(override);
    const target = codexTarget();
    expect(target.evidence).toEqual([override]);
    expect(detect(target)).toBe(true);
    launcher("codex-cli 0.47.0");

    const overridePath = join(override, "config.toml");
    expect(install(target, fixed, false)).toMatchObject({
      status: "configured",
      detail: expect.stringContaining(overridePath),
    });
    expect(brainEntry(overridePath)).toMatchObject({
      http_headers: { "X-Brain-Space": fixed.space },
    });
    expect(existsSync(path)).toBe(false);
  });

  it("names the config in a dry run without probing or editing it", () => {
    const override = join(home, "custom-codex");
    vi.stubEnv("CODEX_HOME", override);
    const overridePath = join(override, "config.toml");
    seedConfig(overridePath);
    launcher("codex-cli 0.47.0");

    expect(install(codexTarget(), fixed, true)).toMatchObject({
      status: "skipped",
      detail: `would configure ${overridePath}`,
    });
    expect(existsSync(probeLog)).toBe(false);
    expect(readFileSync(overridePath)).toEqual(original);
    expect(existsSync(path)).toBe(false);
  });

  it("switches HTTP to stdio and back while preserving user settings", () => {
    const config = `${original.toString()}\n[mcp_servers.brain]\nbearer_token_env_var = "OLD_TOKEN"\nstartup_timeout_sec = 11\n`;
    seedConfig(path, config);
    const target = codexTarget();
    launcher("codex-cli 0.47.0");
    expect(install(target, fixed, false).status).toBe("configured");
    expect(brainEntry(path)).not.toHaveProperty("bearer_token_env_var");

    launcher("codex-cli 0.46.0");
    expect(install(target, fixed, false).status).toBe("configured");
    expect(brainEntry(path)).toEqual({
      startup_timeout_sec: 11,
      command: "npx",
      args: ["-y", expect.stringMatching(/^@brain-db\/mcp@/), "--stdio"],
      env: {
        BRAIN_MCP_BACKEND_URL: remote.backendUrl,
        BRAIN_MCP_API_KEY: key,
        BRAIN_SPACE: fixed.space,
      },
    });

    launcher("codex-cli 0.47.0");
    expect(install(target, fixed, false).status).toBe("configured");
    expect(brainEntry(path)).toEqual({
      startup_timeout_sec: 11,
      url: remote.url,
      http_headers: {
        ...subjectHeader,
        Authorization: `Bearer ${key}`,
        "X-Brain-Space": fixed.space,
      },
    });
    expect(readFileSync(path, "utf8").startsWith(original.toString())).toBe(true);
  });

  it("updates the resolved file while preserving a symlinked config", () => {
    const resolved = join(home, "shared", "codex.toml");
    seedConfig(resolved);
    mkdirSync(dirname(path));
    symlinkSync(resolved, path);
    launcher("codex-cli 0.47.0");

    expect(install(codexTarget(), fixed, false).status).toBe("configured");
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(statSync(resolved).mode & 0o777).toBe(0o600);
    expect(brainEntry(resolved)).toMatchObject({ url: remote.url });
  });

  it("reports a missing binary and leaves the config intact", () => {
    seedConfig(path);
    expectFailure(
      "`codex` is not on PATH. Install it, or skip this client with --client.",
    );
    expect(readFileSync(path)).toEqual(original);
  });

  it.each([126, 127])(
    "reports an unlaunchable Codex (exit %i) without exposing output",
    (code) => {
      seedConfig(path);
      launcher(`codex-cli 0.47.0\n${key}`, code);
      expectFailure("could not run the Codex version probe");
      expect(readFileSync(path)).toEqual(original);
    },
  );

  it.each(["TERM", "KILL"])("reports a probe terminated by SIG%s", (signal) => {
    seedConfig(path);
    writeFileSync(bin, `#!/bin/sh\nkill -${signal} "$$"\n`, { mode: 0o700 });

    expectFailure("could not run the Codex version probe");
    expect(readFileSync(path)).toEqual(original);
  });

  it.each([
    ["malformed TOML", `[mcp_servers.brain\n# ${key}\n`],
    ["inline Brain entry", `[mcp_servers]\nbrain = { command = "${key}" }\n`],
    ["dotted-key Brain entry", `mcp_servers.brain.command = "${key}"\n`],
  ])("refuses %s and preserves the exact config bytes", (_scenario, source) => {
    const bytes = Buffer.from(source);
    seedConfig(path, bytes);
    launcher("codex-cli 0.47.0");

    expect(expectFailure(path)).toBe(
      `${path}: invalid TOML or incompatible Brain MCP entry`,
    );
    expect(readFileSync(path)).toEqual(bytes);
  });

  it("reports a destination parent obstructed by a regular file", () => {
    const parent = dirname(path);
    writeFileSync(parent, original);
    launcher("codex-cli 0.47.0");

    expect(expectFailure(path)).toBe(`${path}: ENOTDIR`);
    expect(readFileSync(parent)).toEqual(original);
  });
});
