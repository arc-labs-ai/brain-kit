import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.js";
import { install } from "../src/clients/install.js";
import { targetById } from "../src/clients/targets.js";
import { connect } from "../src/commands/connect.js";

const ID = "brain@arc-labs";
const KEY = "brain_fixture_claude_key";
const BACKEND = "http://127.0.0.1:8080";
const MCP = "http://127.0.0.1:8765/mcp";
const SPACE = "approved";
const CHECKOUT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const UPDATE = "the installed Brain plugin cannot take the space this connect granted";
const REFUSAL =
  "could not save Brain plugin options; check the installed Claude Code version and run connect again";
const MANIFEST = JSON.parse(
  readFileSync(join(CHECKOUT, "clients/claude-code/.claude-plugin/plugin.json"), "utf8"),
);
const OPTIONS = { api_key: KEY, brain_url: BACKEND, mcp_url: MCP, brain_space: SPACE };

const http = {
  transport: "http",
  name: "brain",
  url: MCP,
  space: SPACE,
  apiKey: KEY,
  backendUrl: BACKEND,
} as const;

describe("Claude Code plugin space", () => {
  let home: string;
  let pluginPath: string;
  let manifestPath: string;
  let logPath: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "claude-code-install-space-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, ".claude"));
    const binDir = join(home, "bin");
    mkdirSync(binDir);
    vi.stubEnv("PATH", `${binDir}:${process.env.PATH}`);
    pluginPath = join(home, "installed-plugin");
    logPath = join(home, "invocations.jsonl");
    const manifestDir = join(pluginPath, ".claude-plugin");
    mkdirSync(manifestDir, { recursive: true });
    manifestPath = join(manifestDir, "plugin.json");
    writeFileSync(manifestPath, JSON.stringify(MANIFEST));

    writeFileSync(
      join(binDir, "claude"),
      `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const log = (entry) => fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(entry) + "\\n");
log({ args });
const command = args.slice(0, 2).join(" ");
if (args[0] === "--version") {
  console.log("fixture Claude Code");
} else if (command === "mcp get") {
  const state = process.env.FIXTURE_CLAUDE_MCP;
  if (state === "absent") {
    console.error('No MCP server named "brain".');
    process.exitCode = 1;
  } else if (state === "fails") {
    console.error("could not read user config");
    process.exitCode = 1;
  } else {
    console.log("brain: foreign standalone server");
  }
} else if (args.slice(0, 3).join(" ") === "plugin marketplace list") {
  console.log(fs.readFileSync(${JSON.stringify(join(home, "marketplaces.json"))}, "utf8"));
  if (process.env.FIXTURE_CLAUDE_MARKETPLACE === "fails") process.exitCode = 1;
} else if (args.slice(0, 3).join(" ") === "plugin marketplace remove") {
  log({ removed: args[3] });
  fs.writeFileSync(${JSON.stringify(join(home, "marketplaces.json"))}, "[]");
} else if (args.slice(0, 3).join(" ") === "plugin marketplace add") {
  log({ added: args[3] });
  fs.writeFileSync(${JSON.stringify(join(home, "marketplaces.json"))}, JSON.stringify([...JSON.parse(fs.readFileSync(${JSON.stringify(join(home, "marketplaces.json"))}, "utf8")), { name: "arc-labs", source: "directory", path: args[3] }]));
} else if (args.slice(0, 3).join(" ") === "plugin marketplace update") {
  log({ refreshed: args[3] });
} else if (command === "plugin update" && args[2] === ${JSON.stringify(ID)}) {
  const update = process.env.FIXTURE_CLAUDE_UPDATE || "up_to_date";
  if (update === "fails") {
    console.error("update refused");
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({ command: "update", outcome: "ok", updateOutcome: update, oldVersion: "0.1.0", newVersion: "0.2.0" }));
  }
} else if (command === "plugin list") {
  const listing = JSON.parse(fs.readFileSync(${JSON.stringify(join(home, "listing.json"))}, "utf8"));
  if (!process.env.FIXTURE_CLAUDE_FRESH_INSTALL || fs.existsSync(process.env.FIXTURE_CLAUDE_FRESH_INSTALL)) {
    console.log(JSON.stringify(listing.records));
  } else console.log("[]");
  process.exitCode = listing.code;
} else if (command === "plugin install" && args[2] === ${JSON.stringify(ID)}) {
  if (process.env.FIXTURE_CLAUDE_INSTALL === "fails") {
    console.error("native install refused", ${JSON.stringify(KEY)});
    process.exitCode = 1;
  } else if (process.env.FIXTURE_CLAUDE_FRESH_INSTALL) {
    fs.writeFileSync(process.env.FIXTURE_CLAUDE_FRESH_INSTALL, "installed");
  }
} else if (command === "plugin configure" && args[2] === ${JSON.stringify(ID)} && args[3] === "--values-stdin") {
  const values = JSON.parse(fs.readFileSync(0, "utf8"));
  log({ values });
  if (process.env.FIXTURE_CLAUDE_CONFIGURE === "refuses") {
    console.error("could not save", values.api_key);
    process.exitCode = 1;
  } else if (process.env.FIXTURE_CLAUDE_CONFIGURE === "secure-storage") {
    console.error("Failed to save sensitive plugin options for brain@arc-labs to secure storage", values.api_key);
    process.exitCode = 1;
  } else if (process.env.FIXTURE_CLAUDE_CONFIGURE === "unsupported") {
    console.error("unknown option --values-stdin", values.api_key);
    process.exitCode = 1;
  } else if (args.includes("--json")) {
    const saved = process.env.FIXTURE_CLAUDE_CONFIGURE === "incomplete"
      ? ["brain_space"]
      : Object.keys(values);
    console.log(JSON.stringify({ saved }));
  }
} else {
  console.error("unexpected fixture command", command);
  process.exitCode = 1;
}
`,
      { mode: 0o700 },
    );
    vi.stubEnv("FIXTURE_CLAUDE_CONFIGURE", "");
    vi.stubEnv("FIXTURE_CLAUDE_UPDATE", "");
    vi.stubEnv("FIXTURE_CLAUDE_MCP", "absent");
    vi.stubEnv("FIXTURE_CLAUDE_INSTALL", "");
    vi.stubEnv("FIXTURE_CLAUDE_MARKETPLACE", "");
    marketplaces([{ name: "arc-labs", source: "directory", path: CHECKOUT }]);
  });

  function marketplaces(entries: unknown): void {
    writeFileSync(join(home, "marketplaces.json"), JSON.stringify(entries));
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  function listing(records: unknown, code = 0): void {
    writeFileSync(join(home, "listing.json"), JSON.stringify({ records, code }));
  }

  function userPlugin(
    paths: { installPath: string; readFromFolder?: string } = { installPath: pluginPath },
  ) {
    return { id: ID, scope: "user", ...paths };
  }

  function invocations(): Array<{
    args?: string[];
    values?: Record<string, string>;
  }> {
    return readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  }

  function claudeCode() {
    const target = targetById("claude-code");
    if (!target) throw new Error("Claude Code target missing");
    return target;
  }

  it.each(["readFromFolder", "installPath"])(
    "configures the approved HTTP workspace using %s and updates it on reinstall",
    (pathField) => {
      listing([
        { id: ID, scope: "project", installPath: "wrong-scope" },
        { id: "other@arc-labs", scope: "user", installPath: "wrong-id" },
        userPlugin(
          pathField === "readFromFolder"
            ? { readFromFolder: pluginPath, installPath: "unused-cache" }
            : { readFromFolder: "", installPath: pluginPath },
        ),
      ]);
      const target = claudeCode();

      expect(install(target, { ...http, space: SPACE }, false).status).toBe("configured");
      expect(install(target, { ...http, space: "other-approved" }, false).status).toBe(
        "configured",
      );
      expect(invocations().flatMap(({ values }) => (values ? [values] : []))).toEqual([
        OPTIONS,
        { ...OPTIONS, brain_space: "other-approved" },
      ]);
    },
  );

  it("refreshes the marketplace and updates an installed plugin to its version", () => {
    listing([userPlugin()]);
    vi.stubEnv("FIXTURE_CLAUDE_UPDATE", "updated");
    const outcome = install(claudeCode(), { ...http, space: SPACE }, false);

    expect(outcome.status).toBe("configured");
    expect(outcome.detail).toContain("updated from 0.1.0 to 0.2.0");
    const calls = invocations().flatMap(({ args }) => (args ? [args.join(" ")] : []));
    const order = ["plugin install", "plugin marketplace update", "plugin update"].map(
      (prefix) => calls.findIndex((call) => call.startsWith(prefix)),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(invocations()).toContainEqual({ refreshed: "arc-labs" });
  });

  it("refuses to configure a plugin it could not update", () => {
    listing([userPlugin()]);
    vi.stubEnv("FIXTURE_CLAUDE_UPDATE", "fails");
    const outcome = install(claudeCode(), { ...http, space: SPACE }, false);

    expect(outcome.status).toBe("failed");
    expect(outcome.detail).toContain("could not update the installed Brain plugin");
    expect(invocations().some(({ values }) => values)).toBe(false);
  });

  it("refuses an HTTP grant without an approved space before changing Claude Code", () => {
    const outcome = install(claudeCode(), { ...http, space: undefined }, false);
    expect(outcome).toMatchObject({
      status: "failed",
      detail: expect.stringContaining("approved space"),
    });
    expect(() => readFileSync(logPath)).toThrow(/ENOENT/);
  });

  it("reports native install failure without disclosing the credential", () => {
    vi.stubEnv("FIXTURE_CLAUDE_INSTALL", "fails");
    const outcome = install(claudeCode(), http, false);
    expect(outcome).toMatchObject({
      status: "failed",
      detail: expect.stringContaining("could not install"),
    });
    expect(outcome.detail).not.toContain(KEY);
    expect(invocations().some(({ values }) => values)).toBe(false);
  });

  it.each(["foreign", "fails"])(
    "leaves native MCP configuration alone when the lookup is %s",
    (mode) => {
      vi.stubEnv("FIXTURE_CLAUDE_MCP", mode);
      const outcome = install(claudeCode(), http, false);
      expect(outcome.status).toBe("failed");
      expect(outcome.detail).toContain(
        mode === "foreign" ? "already exists" : "could not check",
      );
      expect(invocations()).toEqual([
        { args: ["--version"] },
        { args: ["mcp", "get", "brain"] },
      ]);
    },
  );

  it("refuses to write settings when marketplace listing fails", () => {
    vi.stubEnv("FIXTURE_CLAUDE_MARKETPLACE", "fails");
    expect(install(claudeCode(), http, false)).toMatchObject({
      status: "failed",
      detail: expect.stringContaining("could not read"),
    });
    expect(invocations().at(-1)?.args).toEqual([
      "plugin",
      "marketplace",
      "list",
      "--json",
    ]);
  });

  it.each(["refuses", "unsupported"])(
    "sanitizes the failure when credential storage %s",
    (mode) => {
      listing([userPlugin()]);
      vi.stubEnv("FIXTURE_CLAUDE_CONFIGURE", mode);
      const outcome = install(claudeCode(), { ...http, space: SPACE }, false);

      expect(outcome).toMatchObject({ status: "failed", detail: REFUSAL });
      expect(JSON.stringify(outcome)).not.toContain(KEY);
      expect(invocations()).toContainEqual({ values: OPTIONS });
      expect(invocations().some(({ args }) => args?.join(" ").includes(KEY))).toBe(false);
      expect(invocations().filter(({ args }) => args?.[1] === "install")).toHaveLength(1);
    },
  );

  it.each([
    "failed listing",
    "non-array listing",
    "wrong id",
    "wrong scope",
    "missing paths",
    "missing manifest",
    "invalid manifest",
    "wrong option type",
    "missing launcher binding",
  ])("requires the update when capability evidence has %s", (failure) => {
    listing([userPlugin()]);
    switch (failure) {
      case "failed listing":
        listing([userPlugin()], 1);
        break;
      case "non-array listing":
        listing({ installed: [userPlugin()] });
        break;
      case "wrong id":
        listing([{ ...userPlugin(), id: "other@arc-labs" }]);
        break;
      case "wrong scope":
        listing([{ ...userPlugin(), scope: "project" }]);
        break;
      case "missing paths":
        listing([userPlugin({ installPath: "" })]);
        break;
      case "missing manifest":
        rmSync(manifestPath);
        break;
      case "invalid manifest":
        writeFileSync(manifestPath, "{");
        break;
      case "wrong option type":
        writeFileSync(
          manifestPath,
          JSON.stringify({
            ...MANIFEST,
            userConfig: { ...MANIFEST.userConfig, brain_space: { type: "boolean" } },
          }),
        );
        break;
      case "missing launcher binding":
        writeFileSync(manifestPath, JSON.stringify({ userConfig: MANIFEST.userConfig }));
        break;
    }

    const outcome = install(claudeCode(), http, false);
    expect(outcome.status).toBe("failed");
    expect(outcome.detail).toContain(UPDATE);
    expect(outcome.detail).toContain(`${CHECKOUT}/clients/claude-code`);
    expect(invocations().some(({ values }) => values)).toBe(false);
  });

  it("installs one Brain HTTP entry and leaves unrelated marketplaces on repeat connect", () => {
    const unrelated = { name: "unrelated", source: "directory", path: home };
    marketplaces([unrelated]);
    listing([userPlugin()]);
    const target = claudeCode();
    expect(install(target, http, false).status).toBe("configured");
    expect(install(target, http, false).status).toBe("configured");
    expect(invocations().filter((entry) => "added" in entry)).toEqual([
      { added: CHECKOUT },
    ]);
    expect(
      JSON.parse(readFileSync(join(home, "marketplaces.json"), "utf8")),
    ).toContainEqual(unrelated);
    expect(Object.keys(MANIFEST.mcpServers)).toEqual(["brain"]);
    expect(MANIFEST.mcpServers.brain).toEqual({
      type: "http",
      url: "${user_config.mcp_url}",
      headers: {
        Authorization: "Bearer ${user_config.api_key}",
        "X-Brain-Space": "${user_config.brain_space}",
      },
    });
    expect(
      readFileSync(
        join(CHECKOUT, "clients/claude-code", MANIFEST.skills, "brain-memory/SKILL.md"),
        "utf8",
      ),
    ).toContain("name: brain-memory");
  });

  it("preserves an existing Brain marketplace from another source", () => {
    const original = [
      { name: "arc-labs", source: "github", repo: "arc-labs-ai/brain-kit" },
    ];
    marketplaces(original);
    const outcome = install(claudeCode(), http, false);
    expect(outcome.status).toBe("failed");
    expect(outcome.detail).toContain("already registered from arc-labs-ai/brain-kit");
    expect(JSON.parse(readFileSync(join(home, "marketplaces.json"), "utf8"))).toEqual(
      original,
    );
    expect(invocations().at(-1)?.args).toEqual([
      "plugin",
      "marketplace",
      "list",
      "--json",
    ]);
  });

  it("leaves a marketplace of the same name from elsewhere alone", () => {
    const elsewhere = join(home, "someone-else");
    mkdirSync(elsewhere);
    marketplaces([{ name: "arc-labs", source: "directory", path: elsewhere }]);
    listing([userPlugin()]);
    const outcome = install(claudeCode(), http, false);

    expect(outcome.status).toBe("failed");
    expect(outcome.detail).toContain(`already registered from ${elsewhere}`);
    expect(invocations().some((entry) => "removed" in entry || "added" in entry)).toBe(
      false,
    );
  });

  it.each(["secure-storage", "incomplete"])(
    "exits non-zero through the CLI when plugin option saving is %s",
    async (mode) => {
      vi.stubEnv("FIXTURE_CLAUDE_FRESH_INSTALL", join(home, "installed"));
      vi.stubEnv("FIXTURE_CLAUDE_CONFIGURE", mode);
      listing([userPlugin()]);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: URL | string) => {
          const path = new URL(input).pathname;
          if (path === "/v1/connect/config") {
            return Response.json({ backend_url: BACKEND, mcp_url: MCP });
          }
          if (path === "/v1/whoami") {
            return Response.json({ namespace: "fixture", space: SPACE });
          }
          throw new Error(`Unexpected fixture request: ${path}`);
        }),
      );
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);

      expect(
        await main(
          ["connect", "--local", "--client", "claude-code", "--key-stdin"],
          "0.2.0",
          Readable.from([KEY]),
        ),
      ).toBe(1);

      const output = stderr.mock.calls.map(([line]) => String(line)).join("");
      expect(output).toMatch(/Claude Code.*could not save Brain plugin options/);
      if (mode === "secure-storage") expect(output).toContain("secure storage refused");
      expect(output).not.toContain(KEY);
    },
  );

  it("reports an old plugin and still configures Cursor through connect", async () => {
    vi.stubEnv("FIXTURE_CLAUDE_FRESH_INSTALL", join(home, "installed"));
    listing([userPlugin()]);
    writeFileSync(
      manifestPath,
      JSON.stringify({ userConfig: { brain_url: { type: "string" } } }),
    );
    const sessionPath = "/v1/connect/sessions";
    const sessionId = "0123456789abcdef0123456789abcdef";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL | string) => {
        const path = new URL(input).pathname;
        if (path === sessionPath) {
          return Response.json(
            {
              session_id: sessionId,
              session_secret: "fixture-session-secret",
              user_code: "WXYZ-2345",
              approve_url: `${BACKEND}/approve`,
              expires_in: 300,
              expires_at: new Date(Date.now() + 300_000).toISOString(),
            },
            { status: 201, headers: { Location: `${sessionPath}/${sessionId}` } },
          );
        }
        if (path === `${sessionPath}/${sessionId}/stream`) {
          return new Response("event: approved\ndata: {}\n\n", {
            headers: { "content-type": "text/event-stream" },
          });
        }
        if (path === `${sessionPath}/${sessionId}/claim`) {
          return Response.json({
            id: "key-fixture",
            api_key: KEY,
            namespace: "fixture",
            space: SPACE,
            backend_url: BACKEND,
            mcp_url: http.url,
          });
        }
        throw new Error(`Unexpected fixture request: ${path}`);
      }),
    );
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);

    expect(
      await connect({
        backendUrl: BACKEND,
        mcpUrl: undefined,
        selfHost: false,
        clients: ["claude-code", "cursor"],
        dryRun: false,
        noBrowser: true,
        apiKey: undefined,
        namespace: undefined,
        machine: "fixture-machine",
      }),
    ).toBe(1);

    expect(stderr.mock.calls.map(([line]) => String(line))).toEqual(
      expect.arrayContaining([expect.stringMatching(`Claude Code.*${UPDATE}`)]),
    );
    const calls = invocations().flatMap(({ args }) => (args ? [args.join(" ")] : []));
    expect(calls).toContain("plugin list --json");
    expect(calls.some((call) => call.startsWith("plugin configure"))).toBe(false);
    expect(calls).toContain("plugin marketplace update arc-labs");
    expect(
      JSON.parse(readFileSync(join(home, ".cursor", "mcp.json"), "utf8")),
    ).toMatchObject({
      mcpServers: {
        brain: { url: http.url, headers: { "X-Brain-Space": SPACE } },
      },
    });
  });
});
