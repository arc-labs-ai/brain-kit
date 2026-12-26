import { getStaticTOMLValue, parseTOML } from "toml-eslint-parser";
import { describe, expect, it } from "vitest";
import { BRAIN_TOOLS } from "../src/clients/brain-tools.js";
import { SINGLE_RECORD_TOOLS, editCodexToml } from "../src/clients/codex-toml.js";
import type { RemoteSpec, StdioSpec } from "../src/clients/targets.js";

const subjectHeader = { "X-Brain-Subject": "user" };
const dummyKey = "dummy-secret";
const http: RemoteSpec = {
  transport: "http",
  name: "brain",
  url: "https://example.test/mcp",
  backendUrl: "https://example.test",
  apiKey: dummyKey,
  space: "approved",
};
const stdio: StdioSpec = {
  transport: "stdio",
  name: "brain",
  command: "brain-mcp",
  args: ["serve"],
  env: { BRAIN_MCP_API_KEY: dummyKey, BRAIN_MCP_BACKEND_URL: http.backendUrl },
};

/** The Brain entry without its per-tool approval tables, which `approvals` covers. */
function entry(source: string, name = "brain"): unknown {
  const value = getStaticTOMLValue(parseTOML(source)).mcp_servers[name];
  if (value === null || typeof value !== "object") return value;
  const { tools: _tools, ...rest } = value as Record<string, unknown>;
  return rest;
}

/** `editCodexToml` without the per-tool approval tables it appends at the end. */
function edited(source: string, spec: RemoteSpec | StdioSpec): string {
  return editCodexToml(source, spec).replace(
    /\r?\n\[mcp_servers\.[^\r\n]*\.tools\.[a-z_]+\]\r?\napproval_mode = "(?:approve|prompt)"/g,
    "",
  );
}

function approvals(source: string): Record<string, unknown> {
  return getStaticTOMLValue(parseTOML(source)).mcp_servers.brain.tools;
}

function expectRefusal(source: string, spec: RemoteSpec | StdioSpec = http): void {
  expect(() => editCodexToml(source, spec)).toThrowError(
    /^invalid TOML or incompatible Brain MCP entry$/,
  );
  expect(() => editCodexToml(source, spec)).not.toThrowError(dummyKey);
}

describe("editCodexToml", () => {
  it("switches stdio to HTTP and preserves the canonical header and unrelated entries", () => {
    const prefix = "# global\nother =  42 # keep\n\n";
    const controls =
      'startup_timeout_sec =  12 # timeout\nenabled_tools = ["recall"] # filter\n';
    const suffix = '\n[mcp_servers.sibling]\ncommand = "keep"\n';
    const source =
      prefix +
      [
        "[ \"mcp_servers\" . 'brain' ] # brain",
        'command = "old" # command',
        "args = [",
        '  "old", # array comment',
        "] # args",
        'env_vars = ["OTHER"]',
        'cwd = "/old"',
        'bearer_token_env_var = "OLD_TOKEN"',
        'bearer_token = "old"',
        controls.trimEnd(),
        "[mcp_servers.brain.env  ] # env table",
        'BRAIN_SPACE = "old" # old env',
        'OTHER = "old"',
        "[mcp_servers.brain.http_headers] # static",
        '"Authorization"  = "old" # canonical',
        'authorization = "old" # alias',
        '"x-brain-space" = "old"',
        '"x-brain-subject" = "old"',
        '"X-Other"  = "keep" # other static',
        "[mcp_servers.brain.env_http_headers] # inherited",
        '"AUTHORIZATION" = "OLD_TOKEN" # old auth',
        '"X-bRaIn-SpAcE" = "OLD_SPACE"',
        '"x-brain-subject" = "OLD_SUBJECT"',
        '"X-Other" = "ENV_OTHER" # other inherited',
        "",
      ].join("\n") +
      suffix;
    const result = edited(source, http);
    expect(entry(result)).toEqual({
      url: http.url,
      startup_timeout_sec: 12,
      enabled_tools: ["recall"],
      http_headers: {
        Authorization: `Bearer ${dummyKey}`,
        "X-Brain-Space": "approved",
        ...subjectHeader,
        "X-Other": "keep",
      },
      env_http_headers: { "X-Other": "ENV_OTHER" },
    });
    expect(result.startsWith(prefix)).toBe(true);
    expect(result.endsWith(suffix)).toBe(true);
    expect(result).toContain(controls);
    expect(result).toContain("[ \"mcp_servers\" . 'brain' ] # brain\nurl = ");
    expect(result).toContain('"Authorization"  = "Bearer dummy-secret" # canonical');
    expect(result).toContain('"X-Other"  = "keep" # other static');
    expect(result).toContain('"X-Other" = "ENV_OTHER" # other inherited');
    for (const comment of [
      "command",
      "array comment",
      "args",
      "env table",
      "old env",
      "alias",
      "old auth",
    ]) {
      expect(result).toContain(`# ${comment}\n`);
    }
  });

  it("switches HTTP to stdio, clears the fixed space and filters inherited managed names", () => {
    const source = [
      "[mcp_servers.brain]",
      'url = "https://old.example" # old url',
      'bearer_token_env_var = "TOKEN"',
      'bearer_token = "old"',
      'command  = "old" # command',
      'args  = ["old"] # args',
      'cwd  = "/keep" # cwd',
      'env_vars = ["OTHER", "BRAIN_MCP_API_KEY", "BRAIN_MCP_BACKEND_URL", "BRAIN_SPACE", "SECOND"]',
      'disabled_tools = ["forget"] # keep',
      "[mcp_servers.brain.http_headers] # headers",
      'Authorization = "old" # header',
      "[mcp_servers.brain.env_http_headers] # inherited",
      '"X-Other" = "OTHER" # inherited header',
      "[mcp_servers.brain.env] # env",
      'BRAIN_SPACE = "previous" # space',
      'BRAIN_MCP_API_KEY  = "old" # key',
      'LOCAL_ONLY  = "keep" # local',
    ].join("\n");
    const result = edited(source, stdio);
    expect(entry(result)).toEqual({
      command: stdio.command,
      args: stdio.args,
      cwd: "/keep",
      env_vars: ["OTHER", "SECOND"],
      disabled_tools: ["forget"],
      env: { ...stdio.env, LOCAL_ONLY: "keep" },
    });
    expect(result).toContain(
      'command  = "brain-mcp" # command\nargs  = ["serve"] # args\ncwd  = "/keep" # cwd',
    );
    expect(result).toContain('disabled_tools = ["forget"] # keep');
    expect(result).toContain('BRAIN_MCP_API_KEY  = "dummy-secret" # key');
    expect(result.endsWith('LOCAL_ONLY  = "keep" # local')).toBe(true);
    for (const comment of [
      "old url",
      "headers",
      "header",
      "inherited",
      "inherited header",
      "space",
    ]) {
      expect(result).toContain(`# ${comment}\n`);
    }
  });

  it("clears both case-insensitive space selectors on an HTTP reconnect without a fixed space", () => {
    const result = editCodexToml(
      [
        "[mcp_servers.brain]",
        'url = "https://old.example"',
        "[mcp_servers.brain.http_headers]",
        '"X-Brain-Space" = "old"',
        '"x-brain-space" = "older"',
        "[mcp_servers.brain.env_http_headers]",
        '"X-Brain-Space" = "OLD_SPACE"',
        "",
      ].join("\n"),
      { ...http, space: undefined },
    );
    expect(entry(result)).toEqual({
      url: http.url,
      http_headers: { ...subjectHeader, Authorization: `Bearer ${dummyKey}` },
      env_http_headers: {},
    });
  });

  it("appends a quoted server without changing CRLF, inline or dotted siblings, or the final newline", () => {
    const source = [
      'title  = "opaque" # keep',
      "[mcp_servers]",
      'inline = { command = "keep", env = { NAME = "other" } } # keep inline',
      'dotted.command = "keep" # keep dotted',
      "[[mcp_servers.array]]",
      'command = "keep" # keep array',
    ].join("\r\n");
    const spec = {
      ...stdio,
      name: 'brain."test"',
      env: { ...stdio.env, BRAIN_SPACE: "approved" },
    };
    const result = edited(source, spec);
    expect(result).toBe(
      source +
        [
          "",
          '[mcp_servers."brain.\\"test\\""]',
          'command = "brain-mcp"',
          'args = ["serve"]',
          '[mcp_servers."brain.\\"test\\"".env]',
          'BRAIN_MCP_BACKEND_URL = "https://example.test"',
          'BRAIN_MCP_API_KEY = "dummy-secret"',
          'BRAIN_SPACE = "approved"',
        ].join("\r\n"),
    );
    expect(entry(result, spec.name)).toEqual({
      command: spec.command,
      args: spec.args,
      env: spec.env,
    });
  });

  it("preserves a top-level dotted sibling when creating a Brain HTTP entry", () => {
    const sibling = 'mcp_servers.other.command = "keep" # keep dotted top-level\n';
    const result = editCodexToml(sibling, http);
    expect(result.startsWith(sibling)).toBe(true);
    expect(entry(result, "other")).toEqual({ command: "keep" });
    expect(entry(result)).toEqual({
      url: http.url,
      http_headers: {
        ...subjectHeader,
        Authorization: `Bearer ${dummyKey}`,
        "X-Brain-Space": "approved",
      },
    });
  });

  it("preserves a top-level dotted sibling when editing an explicit Brain table", () => {
    const sibling = 'mcp_servers.other.command = "keep" # keep dotted top-level\n';
    const result = editCodexToml(
      `${sibling}[mcp_servers.brain]\nurl = "https://old.example"\n`,
      stdio,
    );
    expect(result.startsWith(sibling)).toBe(true);
    expect(entry(result, "other")).toEqual({ command: "keep" });
    expect(entry(result)).toEqual({
      command: stdio.command,
      args: stdio.args,
      env: stdio.env,
    });
  });

  it("inserts into an existing map at EOF before appending its missing parent table", () => {
    const source = "[mcp_servers.brain.http_headers] # no final newline";
    const result = edited(source, http);
    expect(result).toBe(
      `${source}\nAuthorization = "Bearer dummy-secret"\nX-Brain-Space = "approved"\nX-Brain-Subject = "user"\n[mcp_servers.brain]\nurl = "https://example.test/mcp"`,
    );
    expect(entry(result)).toEqual({
      url: http.url,
      http_headers: {
        ...subjectHeader,
        Authorization: `Bearer ${dummyKey}`,
        "X-Brain-Space": "approved",
      },
    });
  });

  it("round-trips TOML strings and arrays containing quotes, backslashes and control characters", () => {
    const value = 'say "yes"\\\u0000\u0007\b\t\n\f\r\u001f\u007fé😀';
    const spec = {
      ...stdio,
      command: value,
      args: ["first", value],
      env: { BRAIN_SPACE: value },
    };
    const result = editCodexToml("", spec);
    expect(result).toContain("\\u007f");
    expect(result).not.toContain("\u007f");
    expect(entry(result)).toEqual({ command: value, args: spec.args, env: spec.env });
  });

  it("sanitizes malformed input containing credentials", () => {
    expectRefusal(`[mcp_servers.brain]\nurl = "${dummyKey}`);
  });

  it("sanitizes scalar, array and array-of-tables conflicts at all three levels", () => {
    for (const source of [
      `mcp_servers = "${dummyKey}"`,
      "mcp_servers = []",
      "[[mcp_servers]]",
      `[mcp_servers]\nbrain = "${dummyKey}"`,
      "[mcp_servers]\nbrain = []",
      "[[mcp_servers.brain]]",
      `[mcp_servers.brain]\nhttp_headers = "${dummyKey}"`,
      "[mcp_servers.brain]\nenv = []",
      "[[mcp_servers.brain.env_http_headers]]",
    ])
      expectRefusal(source);
  });

  it("refuses inline or dotted definitions of the server or its managed maps", () => {
    for (const source of [
      'mcp_servers = { sibling = { command = "keep" } }',
      `mcp_servers = { brain = { url = "${dummyKey}" } }`,
      `[mcp_servers]\n"brain" = { url = "${dummyKey}" }`,
      `mcp_servers."brain".url = "${dummyKey}"`,
      "[mcp_servers]\nbrain.url = 'old'",
      `[mcp_servers.brain]\nhttp_headers = { Authorization = "${dummyKey}" }`,
      '[mcp_servers.brain]\n"env"."BRAIN_SPACE" = "old"',
    ])
      expectRefusal(source);
  });

  it("refuses nested definitions inside a managed map", () => {
    expectRefusal("[mcp_servers.brain.env]\nNESTED.KEY = 'value'");
    expectRefusal("[mcp_servers.brain.env.NESTED]\nKEY = 'value'");
  });

  it("refuses an array of tool tables before assigning tool approvals", () => {
    expectRefusal("[[mcp_servers.brain.tools]]\nname = 'remember'\n");
  });

  it("refuses an inherited env_vars value that cannot be filtered as a string array", () => {
    expectRefusal("[mcp_servers.brain]\nenv_vars = 'value'", stdio);
    expectRefusal("[mcp_servers.brain]\nenv_vars = ['OTHER', 42]", stdio);
  });

  it("sanitizes a syntax failure introduced during editing", () => {
    expectRefusal("", { ...http, apiKey: `${dummyKey}\ud800` });
  });
});

describe("per-tool approval", () => {
  const modeOf = (name: string) =>
    (approvals(editCodexToml("", http))[name] as { approval_mode?: string } | undefined)
      ?.approval_mode;

  it("approves writes and single-record deletes, asks for scope-wide ones, leaves reads", () => {
    for (const tool of BRAIN_TOOLS) {
      const expected = tool.readOnly
        ? undefined
        : tool.destructive && !SINGLE_RECORD_TOOLS.has(tool.name)
          ? "prompt"
          : "approve";
      expect(modeOf(tool.name), tool.name).toBe(expected);
    }
    expect(modeOf("remember")).toBe("approve");
    expect(modeOf("recall")).toBeUndefined();
  });

  it("lets codex exec forget one memory, the same as remember with replaces", () => {
    expect(modeOf("forget")).toBe("approve");
    expect(modeOf("forget")).toBe(modeOf("remember"));
    for (const name of [
      "delete_statement",
      "retract_statement",
      "delete_relation",
      "unlink",
    ]) {
      expect(modeOf(name), name).toBe("approve");
    }
  });

  it("always asks before a bulk or irreversible scope operation", () => {
    for (const name of [
      "delete_space",
      "delete_session",
      "replace_schema",
      "drop_schema_type",
      "delete_llm_credential",
      "delete_entity",
      "merge_entities",
      "update_entity",
    ]) {
      expect(modeOf(name), name).toBe("prompt");
    }
  });

  it("names only real destructive tools as single-record", () => {
    for (const name of SINGLE_RECORD_TOOLS) {
      const tool = BRAIN_TOOLS.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      expect(tool?.destructive, name).toBe(true);
    }
  });

  it("keeps a tool table's other settings and replaces only its approval", () => {
    const source =
      '[mcp_servers.brain]\nurl = "https://old.test/mcp"\n\n[mcp_servers.brain.tools.remember]\noutput_token_limit = 900\napproval_mode = "prompt"\n';
    const result = editCodexToml(source, http);
    expect(approvals(result).remember).toEqual({
      output_token_limit: 900,
      approval_mode: "approve",
    });
    expect(editCodexToml(result, http)).toBe(result);
  });
});
