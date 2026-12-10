import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ConfigFile,
  WriteError,
  mergeServer,
  readServer,
  removeServer,
} from "../src/clients/json.js";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

const ENTRY = {
  command: "npx",
  args: ["-y", "@brain-db/mcp", "--stdio"],
  env: { BRAIN_MCP_API_KEY: "brain_secret", BRAIN_MCP_BACKEND_URL: "https://x" },
};

let dir: string;
let path: string;
let file: ConfigFile;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "brain-json-"));
  path = join(dir, "mcp.json");
  file = { path, key: "mcpServers" };
});

function read(): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

describe("writing into a config that does not exist yet", () => {
  it("creates it with the server in place", () => {
    const result = mergeServer(file, "brain", ENTRY);
    expect(result.replaced).toBe(false);
    expect(result.backup).toBeUndefined();
    expect(read()).toEqual({ mcpServers: { brain: ENTRY } });
  });

  /** It now holds an API key. */
  it("creates it readable only by its owner", () => {
    mergeServer(file, "brain", ENTRY);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("creates a nested config with an owner-only parent", () => {
    const parent = join(dir, "editor", "config");
    const nested = { ...file, path: join(parent, "mcp.json") };
    mergeServer(nested, "brain", ENTRY);
    expect(readServer(nested, "brain")).toEqual(ENTRY);
    if (process.platform !== "win32") {
      expect(statSync(parent).mode & 0o777).toBe(0o700);
    }
  });
});

describe("writing into someone's existing config", () => {
  it("preserves a config symlink and replaces its backing file", () => {
    const backing = join(dir, "shared.json");
    writeFileSync(backing, JSON.stringify({ mcpServers: {} }));
    if (process.platform !== "win32") chmodSync(backing, 0o644);
    symlinkSync("shared.json", path, "file");

    mergeServer(file, "brain", ENTRY);

    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(readlinkSync(path)).toBe("shared.json");
    expect(readServer({ ...file, path: backing }, "brain")).toEqual(ENTRY);
    if (process.platform !== "win32") {
      expect(statSync(backing).mode & 0o777).toBe(0o600);
    }
  });

  it("keeps the original bytes and removes the temp when rename is denied", async () => {
    const original = JSON.stringify({ mcpServers: {}, keep: 1 });
    writeFileSync(path, original);
    const denied = Object.assign(new Error("rename denied"), { code: "EACCES" });
    const rename = vi.mocked(renameSync);
    const { renameSync: actualRename } =
      await vi.importActual<typeof import("node:fs")>("node:fs");
    rename.withImplementation(
      (from, to) => {
        if (to === path) throw denied;
        actualRename(from, to);
      },
      () => {
        expect(() => mergeServer(file, "brain", ENTRY)).toThrow(
          expect.objectContaining({ code: "EACCES" }),
        );
      },
    );
    expect(readFileSync(path, "utf8")).toBe(original);
    expect(readdirSync(dir).sort()).toEqual(["mcp.json", "mcp.json.brain-backup"]);
  });

  it("keeps their other servers and their unrelated settings", () => {
    writeFileSync(
      path,
      JSON.stringify({
        mcpServers: { theirs: { command: "node", args: ["s.js"] } },
        editorPreference: "do not touch",
      }),
    );
    mergeServer(file, "brain", ENTRY);

    const after = read();
    const servers = after.mcpServers as Record<string, unknown>;
    expect(Object.keys(servers).sort()).toEqual(["brain", "theirs"]);
    expect(after.editorPreference).toBe("do not touch");
  });

  it("reports replacing an entry it already had", () => {
    mergeServer(file, "brain", ENTRY);
    const second = mergeServer(file, "brain", {
      ...ENTRY,
      env: { ...ENTRY.env, BRAIN_MCP_BACKEND_URL: "https://changed" },
    });
    expect(second.replaced).toBe(true);
    expect(readServer(file, "brain")?.env.BRAIN_MCP_BACKEND_URL).toBe("https://changed");
  });

  it("backs it up before the first change", () => {
    const original = JSON.stringify({ mcpServers: {}, keep: 1 });
    writeFileSync(path, original);
    const result = mergeServer(file, "brain", ENTRY);
    expect(result.backup).toBe(`${path}.brain-backup`);
    expect(readFileSync(`${path}.brain-backup`, "utf8")).toBe(original);
  });

  /**
   * The FIRST backup, not the latest. The useful one is from before this tool
   * ever touched the file — overwriting it on a second run would replace the
   * user's original with our own earlier output, which is exactly when
   * somebody reaches for a backup.
   */
  it("does not overwrite the backup on a later run", () => {
    const original = JSON.stringify({ mcpServers: {}, theirs: "original" });
    writeFileSync(path, original);
    mergeServer(file, "brain", ENTRY);
    mergeServer(file, "brain", ENTRY);
    expect(readFileSync(`${path}.brain-backup`, "utf8")).toBe(original);
  });

  it("locks down a file that was world-readable", () => {
    writeFileSync(path, JSON.stringify({ mcpServers: {} }));
    chmodSync(path, 0o644);
    mergeServer(file, "brain", ENTRY);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});

describe("a config this tool must not touch", () => {
  /**
   * The most consequential behaviour in this file. A trailing comma in
   * somebody's config is not permission to delete the rest of it.
   */
  it("refuses unparseable JSON and leaves the bytes alone", () => {
    const broken = '{ "mcpServers": { "keep": {} },, }';
    writeFileSync(path, broken);
    expect(() => mergeServer(file, "brain", ENTRY)).toThrow(WriteError);
    expect(readFileSync(path, "utf8")).toBe(broken);
    expect(existsSync(`${path}.brain-backup`)).toBe(false);
  });

  it("refuses a JSON file that is not an object", () => {
    for (const contents of ["[1,2,3]", '"a string"', "42", "null"]) {
      writeFileSync(path, contents);
      expect(() => mergeServer(file, "brain", ENTRY), `accepted ${contents}`).toThrow(
        WriteError,
      );
      expect(readFileSync(path, "utf8")).toBe(contents);
    }
  });

  /** An app can create its config and never write to it. */
  it("treats an empty file as an empty config rather than corruption", () => {
    for (const contents of ["", "   \n\t "]) {
      writeFileSync(path, contents);
      expect(() => mergeServer(file, "brain", ENTRY)).not.toThrow();
      expect(readServer(file, "brain")).toBeTruthy();
    }
  });

  it("survives an mcpServers that is the wrong type", () => {
    writeFileSync(path, JSON.stringify({ mcpServers: "not an object" }));
    expect(() => mergeServer(file, "brain", ENTRY)).not.toThrow();
    expect(readServer(file, "brain")).toBeTruthy();
  });
});

/**
 * These files are JSONC, and the whole of a developer's editor configuration
 * can live in one of them. A write that costs someone their comments, their
 * key order or their indentation is a worse outcome than not configuring the
 * client at all, so the guarantee is bytes: everything outside the one property
 * being written comes out exactly as it went in.
 */
describe("what a merge leaves of the rest of the file", () => {
  /** A header of `//` comments above the object, and a trailing comma in it. */
  const COMMENTED = `// my settings
// second line
{
  // the theme I like
  "theme": "cave-light",
  "tab_size": 2,
}
`;

  /** The block a merge adds, so what is left can be compared to the original. */
  const ADDED = /^ {2}"mcpServers": \{[\s\S]*?\n {2}\},\n/m;

  it("gives back the original bytes once the added block is taken out", () => {
    writeFileSync(path, COMMENTED);
    mergeServer(file, "brain", ENTRY);
    expect(readFileSync(path, "utf8").replace(ADDED, "")).toBe(COMMENTED);
  });

  it("keeps the comments, the trailing comma and the key order", () => {
    writeFileSync(path, COMMENTED);
    mergeServer(file, "brain", ENTRY);

    const after = readFileSync(path, "utf8");
    expect(after).toContain("// my settings\n// second line\n");
    expect(after).toContain("  // the theme I like\n");
    expect(after).toContain('"tab_size": 2,\n');
    expect(after.indexOf('"theme"')).toBeLessThan(after.indexOf('"tab_size"'));
    expect(readServer(file, "brain")).toEqual(ENTRY);
  });

  /** A comment inside the server map survives a server being added beside it. */
  it("adds a second server to a commented map without disturbing the first", () => {
    const existing = `{
  "mcpServers": {
    // theirs, do not touch
    "theirs": { "command": "node", "args": ["s.js"] },
  },
}
`;
    writeFileSync(path, existing);
    mergeServer(file, "brain", ENTRY);

    const after = readFileSync(path, "utf8");
    expect(after).toContain("    // theirs, do not touch\n");
    expect(after).toContain('"theirs": { "command": "node", "args": ["s.js"] },\n');
    expect(readServer(file, "theirs")).toBeTruthy();
    expect(readServer(file, "brain")).toEqual(ENTRY);
  });

  /**
   * Replaced in place, not added again. Two entries under one name is a file
   * whose later copy silently wins, and the user sees the one they can read.
   */
  it("replaces an entry it already has instead of writing a second one", () => {
    writeFileSync(
      path,
      `// keep me
{
  "mcpServers": {
    "brain": { "url": "https://old.test/mcp", "headers": {} },
    "theirs": { "command": "node", "args": [] },
  },
}
`,
    );
    const result = mergeServer(file, "brain", ENTRY);

    const after = readFileSync(path, "utf8");
    expect(result.replaced).toBe(true);
    expect(after.match(/"brain":/g)).toHaveLength(1);
    expect(after).not.toContain("https://old.test/mcp");
    expect(after).toContain("// keep me\n");
    expect(readServer(file, "theirs")).toBeTruthy();
  });

  it("indents the entry the way the file is already indented", () => {
    writeFileSync(path, '{\n\t"theme": "cave-light"\n}\n');
    mergeServer(file, "brain", ENTRY);
    const after = readFileSync(path, "utf8");
    expect(after).toContain('\n\t"mcpServers": {\n\t\t"brain": {');
    expect(after).not.toContain('  "mcpServers"');
  });

  it("keeps CRLF line endings CRLF", () => {
    writeFileSync(path, '{\r\n  "theme": "cave-light"\r\n}\r\n');
    mergeServer(file, "brain", ENTRY);
    const after = readFileSync(path, "utf8");
    expect(after).toContain('\r\n  "mcpServers": {\r\n');
    expect(after.split("\n").filter((l) => l !== "" && !l.endsWith("\r"))).toEqual([]);
  });

  /** A new file is laid out, not written as one line. */
  it("lays out a config it creates", () => {
    mergeServer(file, "brain", ENTRY);
    expect(readFileSync(path, "utf8")).toBe(
      `{\n  "mcpServers": {\n    "brain": {\n      "command": "npx",\n      "args": [\n        "-y",\n        "@brain-db/mcp",\n        "--stdio"\n      ],\n      "env": {\n        "BRAIN_MCP_API_KEY": "brain_secret",\n        "BRAIN_MCP_BACKEND_URL": "https://x"\n      }\n    }\n  }\n}\n`,
    );
  });

  /** Writing into a map an app created and left empty. */
  it("lays out the entry when the map it goes into is empty", () => {
    writeFileSync(path, '{\n  "theme": "cave-light",\n  "mcpServers": {}\n}\n');
    mergeServer(file, "brain", ENTRY);
    const after = readFileSync(path, "utf8");
    expect(after).toContain('"mcpServers": {\n    "brain": {\n');
    expect(after).toContain("\n  }\n}\n");
  });

  /**
   * Removing the first entry of a map takes the whitespace on both sides of
   * it, and the next entry has to keep the line and indentation it had.
   */
  it("leaves the next entry on its own line when it removes the first", () => {
    writeFileSync(
      path,
      `{\n  "mcpServers": {\n    "brain": { "url": "https://x.test/mcp", "headers": {} },\n    "theirs": { "command": "node", "args": [] }\n  }\n}\n`,
    );
    expect(removeServer(file, "brain")).toBe(true);
    expect(readFileSync(path, "utf8")).toBe(
      `{\n  "mcpServers": {\n    "theirs": { "command": "node", "args": [] }\n  }\n}\n`,
    );
  });

  /** The only entry going leaves an empty map, not a line of spaces. */
  it("leaves no trailing whitespace when it removes the only entry", () => {
    writeFileSync(
      path,
      `// mine\n{\n  "mcpServers": {\n    "brain": { "url": "https://x.test/mcp", "headers": {} }\n  },\n}\n`,
    );
    expect(removeServer(file, "brain")).toBe(true);
    expect(readFileSync(path, "utf8")).toBe(`// mine\n{\n  "mcpServers": {\n  },\n}\n`);
  });

  it("leaves the comments in place when it removes a server", () => {
    const existing = `// keep me
{
  "mcpServers": {
    // theirs
    "theirs": { "command": "node", "args": [] },
    "brain": { "url": "https://x.test/mcp", "headers": {} },
  },
}
`;
    writeFileSync(path, existing);
    expect(removeServer(file, "brain")).toBe(true);

    const after = readFileSync(path, "utf8");
    expect(after).toContain("// keep me\n");
    expect(after).toContain("    // theirs\n");
    expect(after).not.toContain("https://x.test/mcp");
    expect(readServer(file, "theirs")).toBeTruthy();
  });

  /**
   * A comment is readable input; a syntax error is not. The distinction is the
   * point: refusing a commented file would fail every Zed user, and rewriting a
   * broken one would cost them the rest of it.
   */
  it("refuses a syntax error a comment cannot excuse", () => {
    for (const broken of [
      "// mine\n{{{",
      '// mine\n{ "mcpServers": { "keep": {} }',
      '// mine\n{ "theme" "cave-light" }',
    ]) {
      writeFileSync(path, broken);
      expect(() => mergeServer(file, "brain", ENTRY), `accepted ${broken}`).toThrow(
        WriteError,
      );
      expect(readFileSync(path, "utf8")).toBe(broken);
      expect(existsSync(`${path}.brain-backup`)).toBe(false);
    }
  });

  it("names the line the refusal is about", () => {
    writeFileSync(path, '// mine\n{\n  "theme": "cave-light",\n  "oops": ,\n}\n');
    expect(() => mergeServer(file, "brain", ENTRY)).toThrow(/line 4/);
  });
});

describe("reading back and removing", () => {
  it("finds the entry it wrote", () => {
    mergeServer(file, "brain", ENTRY);
    expect(readServer(file, "brain")).toEqual(ENTRY);
  });

  it("reports nothing for a file or entry that is not there", () => {
    expect(readServer(file, "brain")).toBeUndefined();
    mergeServer(file, "brain", ENTRY);
    expect(readServer(file, "other")).toBeUndefined();
  });

  /** Inspecting is not writing: a broken file is reported as "no entry". */
  it("does not throw while inspecting an unparseable file", () => {
    writeFileSync(path, "{{{");
    expect(readServer(file, "brain")).toBeUndefined();
  });

  it("removes only the named entry", () => {
    mergeServer(file, "brain", ENTRY);
    mergeServer(file, "theirs", { command: "node", args: [], env: {} });
    expect(removeServer(file, "brain")).toBe(true);
    expect(readServer(file, "brain")).toBeUndefined();
    expect(readServer(file, "theirs")).toBeTruthy();
  });

  it("reports nothing removed when there was nothing to remove", () => {
    expect(removeServer(file, "brain")).toBe(false);
    mergeServer(file, "theirs", { command: "node", args: [], env: {} });
    expect(removeServer(file, "brain")).toBe(false);
  });
});
