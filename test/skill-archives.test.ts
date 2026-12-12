import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bundledSkillsDir,
  packageSkills,
  removeSkillArchives,
} from "../src/clients/skills.js";

/** Every entry of a ZIP from its local headers, inflated. */
function entries(zip: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let at = 0;
  while (zip.readUInt32LE(at) === 0x04034b50) {
    const size = zip.readUInt32LE(at + 18);
    const nameLength = zip.readUInt16LE(at + 26);
    const extra = zip.readUInt16LE(at + 28);
    const name = zip.subarray(at + 30, at + 30 + nameLength).toString("utf8");
    const start = at + 30 + nameLength + extra;
    out.set(name, inflateRawSync(zip.subarray(start, start + size)));
    at = start + size;
  }
  return out;
}

const skills = readdirSync(bundledSkillsDir()).filter((name) =>
  name.startsWith("brain-"),
);

describe("skill archives for an upload-only client", () => {
  let dir: string;
  beforeEach(() => {
    dir = join(mkdtempSync(join(tmpdir(), "brain-archives-")), "skills-dist");
  });
  afterEach(() => rmSync(join(dir, ".."), { recursive: true, force: true }));

  it("builds one zip per skill with the skill folder at the top", () => {
    const built = packageSkills(false, dir);
    expect(built.map((r) => r.status)).toEqual(skills.map(() => "installed"));
    for (const name of skills) {
      const files = entries(readFileSync(join(dir, `${name}.zip`)));
      expect([...files.keys()].every((path) => path.startsWith(`${name}/`))).toBe(true);
      expect(files.get(`${name}/SKILL.md`)?.toString("utf8")).toBe(
        readFileSync(join(bundledSkillsDir(), name, "SKILL.md"), "utf8"),
      );
    }
    expect(
      entries(readFileSync(join(dir, "brain-memory.zip"))).has(
        "brain-memory/references/tool-index.md",
      ),
    ).toBe(true);
  });

  it("leaves current archives alone and writes nothing on a dry run", () => {
    expect(
      packageSkills(true, dir).every((r) => r.detail.startsWith("would build")),
    ).toBe(true);
    expect(() => readdirSync(dir)).toThrow();
    packageSkills(false, dir);
    expect(packageSkills(false, dir).every((r) => r.detail.endsWith("is current"))).toBe(
      true,
    );
  });

  it("removes only its archives and then the empty folder", () => {
    packageSkills(false, dir);
    expect(removeSkillArchives(false, dir).map((r) => r.status)).toEqual(
      skills.map(() => "removed"),
    );
    expect(() => readdirSync(dir)).toThrow();
  });
});
