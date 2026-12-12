import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const read = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8"));

describe("the Claude Code plugin version", () => {
  /* Claude Code updates an installed plugin only when its version changes, so a
     release that left the plugin version behind would keep every existing
     install on the previous skills and hooks. release-please writes both. */
  it("is the package version", () => {
    expect(read("clients/claude-code/.claude-plugin/plugin.json").version).toBe(
      read("package.json").version,
    );
  });

  it("is written by release-please with the package version", () => {
    const config = read("release-please-config.json");
    expect(config.packages["."]["extra-files"]).toContainEqual({
      type: "json",
      path: "clients/claude-code/.claude-plugin/plugin.json",
      jsonpath: "$.version",
    });
  });
});
