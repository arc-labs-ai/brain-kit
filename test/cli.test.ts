/**
 * Argument parsing, and the two ways a hand-rolled parser goes quietly wrong.
 *
 * 1. A command is added to the `Parsed` union and to the word list, and the
 *    dispatcher's switch is never extended — so it parses, falls through, and
 *    the process exits having done nothing. TypeScript catches that one only
 *    because the switch is exhaustive over the union, which is why the union
 *    is written out rather than inferred from a string.
 * 2. A command exists and is not in the usage text, so the only way to find it
 *    is to read the source. The last test here is the one that fails when that
 *    happens.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOCAL_BACKEND,
  type Parsed,
  USAGE,
  UsageError,
  main,
  parse,
} from "../src/cli.js";

/** Every option the parser accepts, as somebody would type it. */
const OPTIONS = [
  "--backend",
  "--local",
  "--mcp-url",
  "--self-host",
  "--client",
  "--key-stdin",
  "--namespace",
  "--machine",
  "--no-browser",
  "--keep-skills",
  "--dry-run",
];

/** Every command word the parser accepts. */
const COMMANDS: Array<Parsed["command"]> = [
  "connect",
  "disconnect",
  "doctor",
  "help",
  "version",
];

describe("picking a command", () => {
  /** Somebody who typed `npx @brain-db/cli` wants to be set up, not helped. */
  it("treats a bare invocation as connect", () => {
    expect(parse([]).command).toBe("connect");
  });

  it("takes a leading bare word as the command", () => {
    expect(parse(["disconnect"]).command).toBe("disconnect");
    expect(parse(["doctor"]).command).toBe("doctor");
    expect(parse(["connect"]).command).toBe("connect");
  });

  it("refuses a word it does not know", () => {
    expect(() => parse(["frobnicate"])).toThrow(UsageError);
  });

  /**
   * `uninstall` is what people type when they want this gone, and it is not
   * the name of the command. Being told the name beats being handed a list.
   */
  it("names the command somebody probably meant", () => {
    expect(() => parse(["uninstall"])).toThrow(/did you mean `disconnect`/);
    expect(() => parse(["remove"])).toThrow(/did you mean `disconnect`/);
    expect(() => parse(["install"])).toThrow(/did you mean `connect`/);
    expect(() => parse(["status"])).toThrow(/did you mean `doctor`/);
  });
});

describe("options", () => {
  it("defaults to keeping nothing and writing for real", () => {
    const parsed = parse(["disconnect"]);
    expect(parsed.keepSkills).toBe(false);
    expect(parsed.keepKey).toBe(false);
    expect(parsed.dryRun).toBe(false);
  });

  it("reads --keep-key", () => {
    expect(parse(["disconnect", "--keep-key"]).keepKey).toBe(true);
  });

  it("reads --keep-skills and --dry-run", () => {
    const parsed = parse(["disconnect", "--keep-skills", "--dry-run"]);
    expect(parsed.keepSkills).toBe(true);
    expect(parsed.dryRun).toBe(true);
  });

  it("collects repeated --client", () => {
    expect(
      parse(["disconnect", "--client", "cursor", "--client", "codex"]).clients,
    ).toEqual(["cursor", "codex"]);
  });

  it("refuses an option it does not know", () => {
    expect(() => parse(["disconnect", "--purge-everything"])).toThrow(UsageError);
  });

  it("refuses an option whose value is missing", () => {
    expect(() => parse(["disconnect", "--client"])).toThrow(/needs a value/);
  });
});

describe("the backend", () => {
  beforeEach(() => {
    vi.stubEnv("BRAIN_MCP_BACKEND_URL", undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("has no default", () => {
    expect(parse([]).backendUrl).toBeUndefined();
    expect(parse(["connect", "--backend", "  "]).backendUrl).toBeUndefined();
  });

  it("is the local stack with --local", () => {
    expect(parse(["--local"]).backendUrl).toBe(LOCAL_BACKEND);
    expect(LOCAL_BACKEND).toBe("http://127.0.0.1:8080");
  });

  it("is the named URL without its trailing slash", () => {
    expect(parse(["--backend", "https://brain.example.test/"]).backendUrl).toBe(
      "https://brain.example.test",
    );
    vi.stubEnv("BRAIN_MCP_BACKEND_URL", "https://env.example.test");
    expect(parse([]).backendUrl).toBe("https://env.example.test");
  });

  it("must be named for connect, which then does nothing", async () => {
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      expect(await main([], "0.0.0")).toBe(1);
      expect(await main(["connect", "--dry-run"], "0.0.0")).toBe(1);
      expect(fetch).not.toHaveBeenCalled();
      const printed = [...err.mock.calls, ...out.mock.calls]
        .map((c) => String(c[0]))
        .join("");
      expect(printed).toContain("--backend <url>, or --local");
    } finally {
      err.mockRestore();
      out.mockRestore();
      fetch.mockRestore();
    }
  });
});

describe("the usage text", () => {
  /**
   * A command nobody can discover is a command nobody runs. `help` and
   * `version` are flags in the text rather than words, so they are exempt.
   */
  it("names every command that is not a flag", () => {
    for (const command of COMMANDS) {
      if (command === "help" || command === "version") continue;
      expect(USAGE, `${command} is missing from USAGE`).toContain(command);
    }
  });

  it("describes the issuer namespace assertion for a supplied key", () => {
    expect(USAGE).toMatch(
      /--namespace <name>\s+require a supplied key's namespace at its issuer\s+to match this name/,
    );
  });

  it("limits default revocation to proven unshared handoff keys", () => {
    expect(USAGE).toMatch(
      /--keep-key\s+disconnect: preserve an otherwise revocable key\s+\(only proven unshared handoff keys are eligible\s+for revocation by default\)/,
    );
  });

  it("names every option the parser accepts", () => {
    for (const option of OPTIONS) {
      expect(USAGE, `${option} is missing from USAGE`).toContain(option);
    }
  });
});

/**
 * A key on argv lands in shell history and `ps`, so the parser takes none:
 * the key comes from `BRAIN_MCP_API_KEY` or is piped under `--key-stdin`.
 */
describe("the key", () => {
  it("is never an argument", () => {
    expect(() => parse(["disconnect", "--key", "brain_secret"])).toThrow(UsageError);
    expect(parse(["disconnect", "--key-stdin"]).keyFromStdin).toBe(true);
  });

  it("is refused from a terminal or an empty pipe, before anything runs", async () => {
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      const tty = Object.assign(Readable.from([]), { isTTY: true });
      expect(await main(["disconnect", "--key-stdin"], "0.0.0", tty)).toBe(1);
      expect(
        await main(["disconnect", "--key-stdin"], "0.0.0", Readable.from(["  \n"])),
      ).toBe(1);
      expect(fetch).not.toHaveBeenCalled();
      const printed = [...err.mock.calls, ...out.mock.calls]
        .map((c) => String(c[0]))
        .join("");
      expect(printed).toContain("--key-stdin read no key from stdin");
    } finally {
      err.mockRestore();
      out.mockRestore();
      fetch.mockRestore();
    }
  });
});

/**
 * The README is the page people read before they run anything, so an option
 * that exists only in `--help` is an option most users never find. This is a
 * sync test, not a style check: it fails when the two drift.
 */
describe("the README", () => {
  const readme = readFileSync(join(import.meta.dirname, "..", "README.md"), "utf8");

  it("documents every option the parser accepts", () => {
    for (const option of OPTIONS) {
      expect(readme, `${option} is missing from README.md`).toContain(`\`${option}`);
    }
  });

  it("documents every command", () => {
    for (const command of COMMANDS) {
      if (command === "help" || command === "version") continue;
      expect(readme, `${command} is missing from README.md`).toContain(
        `npx @brain-db/cli ${command === "connect" ? "" : command}`.trim(),
      );
    }
  });
});
