import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sessionGuide } from "../clients/claude-code/hooks/events/session-start.mjs";
import { BRAIN_INSTRUCTIONS } from "../src/clients/instructions.js";
import {
  bundledSkillsDir,
  installSkills,
  installedSkills,
  removeSkills,
  skillDrift,
} from "../src/clients/skills.js";

/**
 * The shipped skills, checked against the Agent Skills spec and against each
 * other.
 *
 * These files are the only thing that tells an agent Brain has a surface
 * beyond `remember` and `recall`. Nothing at runtime validates them: a skill
 * whose `name` disagrees with its directory is silently ignored by the
 * clients that load it, and a reference link that points nowhere costs a read
 * and returns nothing — both fail quietly, in somebody else's session.
 */

const SKILLS_DIR = join(import.meta.dirname, "..", "skills");
const INDEX = join(SKILLS_DIR, "brain-memory/references/tool-index.md");

it("defers to the memory workflow and calls recall for each missing part", () => {
  const guide = readFileSync(
    join(SKILLS_DIR, "brain-memory/references/guide.md"),
    "utf8",
  );
  const recall = guide.split("## `recall`\n")[1]?.split("\n## ")[0];
  expect(recall?.trimStart()).toMatch(
    /^Follow the \[work-start rule in the brain-memory skill\]\(\.\.\/SKILL\.md#before-and-after-work\)\.\s+Call `recall` separately for each missing part\./,
  );
});

it("ships the same workflow in the plugin and CLI guidance", () => {
  const path = "brain-memory/SKILL.md";
  const bundled = readFileSync(join(bundledSkillsDir(), path), "utf8");
  const plugin = readFileSync(
    join(import.meta.dirname, "../clients/claude-code/skills", path),
    "utf8",
  );
  expect(plugin).toBe(bundled);
  const workflow = bundled
    .split("## Before and after work\n")[1]
    ?.split("\n## ")[0]
    ?.trim();
  expect(workflow).toContain("recall the task topic and project conventions separately");
  expect(workflow).toContain("satisfies only that recall");
  expect(workflow).toContain(
    'For each missing part, call `recall` with\n`{"query": "<topic or project conventions>", "max_results": 5}`',
  );
  expect(workflow).toContain(
    'Use `remember` without being asked: `{"content": "<standalone sentence>"}`.',
  );
  expect(workflow).toContain(
    "Save durable facts recall missed and future sessions need.",
  );
  expect(workflow).toMatch(
    /Save user-stated\s+preferences, conventions and decisions when stated\./,
  );
  expect(workflow).toMatch(
    /Save one or two durable\s+facts from the work after it ends\./,
  );
  expect(workflow).toMatch(
    /Exclude secrets, code, your own changes,\s+task status and run results/,
  );
  expect(sessionGuide()).toContain(workflow);
  expect(BRAIN_INSTRUCTIONS).toContain(workflow);
});

function skillDirs(): string[] {
  return readdirSync(SKILLS_DIR).filter((name) =>
    statSync(join(SKILLS_DIR, name)).isDirectory(),
  );
}

function frontmatter(dir: string): Record<string, string> {
  const body = readFileSync(join(SKILLS_DIR, dir, "SKILL.md"), "utf8");
  const match = /^---\n([\s\S]*?)\n---/.exec(body);
  if (!match) throw new Error(`${dir}/SKILL.md has no frontmatter`);
  const out: Record<string, string> = {};
  // Values may wrap across lines; a new key starts at column zero.
  let key = "";
  for (const line of (match[1] ?? "").split("\n")) {
    const kv = /^([a-z-]+):\s*(.*)$/.exec(line);
    if (kv?.[1]) {
      key = kv[1];
      out[key] = kv[2] ?? "";
    } else if (key) {
      out[key] = `${out[key]} ${line.trim()}`.trim();
    }
  }
  return out;
}

describe("every shipped skill", () => {
  it("there is more than one, covering more than the core loop", () => {
    // The whole point of this set: `remember`/`recall` is 2 of 49 tools, and
    // a single skill left the other 47 invisible.
    expect(skillDirs().length).toBeGreaterThan(1);
  });

  for (const dir of skillDirs()) {
    describe(dir, () => {
      it("has a SKILL.md", () => {
        expect(existsSync(join(SKILLS_DIR, dir, "SKILL.md"))).toBe(true);
      });

      /** The spec is explicit: `name` must match the parent directory. */
      it("names itself after its directory", () => {
        expect(frontmatter(dir).name).toBe(dir);
      });

      it("has a name the spec accepts", () => {
        const name = frontmatter(dir).name ?? "";
        expect(name.length).toBeGreaterThan(0);
        expect(name.length).toBeLessThanOrEqual(64);
        expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      });

      /**
       * The description is the ONLY thing loaded at startup, and it is what
       * decides whether the skill ever fires. An empty or over-long one is a
       * skill that never activates, or one that costs every session.
       */
      it("has a description within the spec's bounds", () => {
        const description = frontmatter(dir).description ?? "";
        expect(description.length).toBeGreaterThan(80);
        expect(description.length).toBeLessThanOrEqual(1024);
      });

      /**
       * Progressive disclosure: the body is paid on every activation, so it
       * carries the common path and links the rest from `references/`.
       */
      it("keeps its body short", () => {
        const body = readFileSync(join(SKILLS_DIR, dir, "SKILL.md"), "utf8");
        expect(body.length).toBeLessThan(1600);
      });

      /** A plain remember or recall must not pull a skill into a session. */
      it("describes only work beyond a plain remember or recall", () => {
        expect(frontmatter(dir).description ?? "").toMatch(/plain remember or recall/);
        expect((frontmatter(dir).description ?? "").length).toBeLessThanOrEqual(300);
      });

      it("has no reference link that points nowhere", () => {
        const body = readFileSync(join(SKILLS_DIR, dir, "SKILL.md"), "utf8");
        for (const [, target] of body.matchAll(/\]\((references\/[^)]+)\)/g)) {
          expect(
            existsSync(join(SKILLS_DIR, dir, target as string)),
            `${dir}/SKILL.md links to ${target}, which does not exist`,
          ).toBe(true);
        }
      });
    });
  }
});

describe("the tool index", () => {
  const body = () => readFileSync(INDEX, "utf8");

  it("exists, because brain-memory points at it", () => {
    expect(existsSync(INDEX)).toBe(true);
  });

  it("agrees with its own count", () => {
    const claimed = Number(/, (\d+) in all\./.exec(body())?.[1]);
    const listed = [...body().matchAll(/^- \*\*`([a-z_]+)`\*\*/gm)].length;
    expect(claimed).toBe(listed);
  });

  it("lists each tool exactly once", () => {
    const names = [...body().matchAll(/^- \*\*`([a-z_]+)`\*\*/gm)].map((m) => m[1]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("mirrors registered descriptions and scope guidance", async () => {
    const rows = new Map(
      Array.from(
        body().matchAll(/^- \*\*`([a-z_]+)`\*\* — (.+) \[Guide\]\(/gm),
        ([, name, description]) => [name, description],
      ),
    );
    const safeguards = new Map([
      ["delete_space", "confirm_space_id"],
      ["resolve_entity", "allow_create"],
    ]);
    const guidance = {
      delete_space:
        /Irreversibly erase the exact space.*forget permission.*Legal hold.*`confirm_space_id`.*`whoami`.*mismatched ID refuses deletion/,
      delete_session:
        /forget its memories in this space.*hard delete is refused under legal hold/,
      update_entity: /in the selected space.*replaces existing attributes/,
      delete_entity:
        /Tombstone an entity in the selected space.*removing it from name resolution/,
      supersede_relation: /Replace a relation in the selected space.*keep its history/,
      delete_relation:
        /Tombstone a relation in the selected space.*traversals stop following it/,
      supersede_statement: /Replace a claim in the selected space.*keeping its history/,
      delete_statement: /Tombstone a claim in the selected space.*keep the row for audit/,
      retract_statement: /Retract a claim in the selected space.*resolve permission/,
      statement_history: /supersession chain in the selected space.*Follow cursor/,
      materialize_directives: /selected space's current textual preferences/,
      plan: /facts in one existing space/,
      reason: /evidence in one existing space/,
      list_spaces: /Reads namespace data.*cross_shard_complete: false.*partial list/,
      trace_query:
        /refuses query tracing on an exact space.*`explain_query`.*`recall` with `include_trace`/,
      encode_vector: /Refused on a created space.*without a space fail/,
      create_statement: /selected space.*Cite 1-8 distinct active memories/,
      get_entity:
        /Read by id in the selected space.*merged id resolves to the surviving entity/,
      resolve_entity:
        /selected space.*canonical names take precedence.*ambiguous.*`allow_create`.*refused in an exact space, even on a match/,
    };
    for (const [name, pattern] of Object.entries(guidance)) {
      expect(rows.get(name), name).toMatch(pattern);
    }

    const serverPath = "../node_modules/@brain-db/mcp/dist/server/index.js";
    const { buildServer } = await import(serverPath);
    const registered = buildServer({ nameClient() {} }, { readsLocalEnvironment: true })
      ._registeredTools as Record<
      string,
      {
        description: string;
        inputSchema: { shape: Record<string, { description: string }> };
      }
    >;
    const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
    expect(rows.size).toBe(Object.keys(registered).length);
    for (const [name, tool] of Object.entries(registered)) {
      const description = normalize(tool.description);
      const parameter = safeguards.get(name);
      const expected = parameter
        ? `${description} \`${parameter}\` — ${normalize(tool.inputSchema.shape[parameter].description)}`
        : description;
      expect(rows.get(name), name).toBe(expected);
    }
  });

  it("only sends the reader to skills that exist", () => {
    const dirs = new Set(skillDirs());
    for (const [, named] of body().matchAll(/^## .+ — `([a-z-]+)`$/gm)) {
      expect(
        dirs.has(named as string),
        `the index routes to ${named}, which is not a skill`,
      ).toBe(true);
    }
  });

  /** Every tool must be reachable from some group. */
  it("routes every tool to a skill", () => {
    const groups = [...body().matchAll(/^## .+ — `([a-z-]+)`$/gm)].length;
    expect(groups).toBeGreaterThan(0);
    expect(body()).not.toMatch(/^- \*\*`[a-z_]+`\*\* — \s*$/m);
  });

  it("matches the installed server's registered HTTP and stdio inventories", () => {
    execFileSync(process.execPath, [
      join(import.meta.dirname, "../scripts/build-tool-index.mjs"),
      "--check",
    ]);
  });

  it("links every tool to exactly one owning section", () => {
    const sections: [string, string][] = [];
    for (const file of readdirSync(SKILLS_DIR, { recursive: true })) {
      if (!file.endsWith(".md")) continue;
      const guide = readFileSync(join(SKILLS_DIR, file), "utf8");
      for (const match of guide.matchAll(/^#{2,6} `([a-z_0-9]+)`$/gm)) {
        sections.push([match[1] as string, `${file}#${match[1]}`]);
      }
    }
    const links = [
      ...body().matchAll(
        /^- \*\*`([a-z_0-9]+)`\*\* .*\[Guide\]\(\.\.\/\.\.\/([^)]+)\)/gm,
      ),
    ].map((match) => [match[1], match[2]]);
    expect(links).toHaveLength([...body().matchAll(/^- \*\*`[a-z_0-9]+`\*\*/gm)].length);
    expect(sections.sort()).toEqual(links.sort());
  });

  it("documents workspace selection and provisioning before reconnect", () => {
    const guide = readFileSync(
      join(SKILLS_DIR, "brain-workspace/references/guide.md"),
      "utf8",
    );
    const identity = guide.split("## `whoami`\n")[1]?.split("\n## ")[0];
    expect(identity).toMatch(
      /run `brain connect` and pick an existing\s+workspace in the browser handoff\. If the workspace is missing from the picker,\s+create it in the dashboard first, then rerun `brain connect` and pick it\.\s+Verify the identity again/,
    );
  });

  it("requires space erasure confirmation and honors credential transport limits", () => {
    const guide = readFileSync(
      join(SKILLS_DIR, "brain-workspace/references/guide.md"),
      "utf8",
    );
    const section = (name: string) =>
      guide.split(`## \`${name}\`\n`)[1]?.split("\n## ")[0];
    const erase = section("delete_space");
    expect(erase).toMatch(
      /Stop without calling `delete_space` if\s+confirmation is missing/,
    );
    expect(erase).toContain(
      '`delete_space({"confirm_space_id":"<confirmed space_id>"})`',
    );
    expect(erase).toMatch(/mismatch or an exact-space\s+refusal deletes nothing/);
    for (const tool of ["put_llm_credential", "delete_llm_credential"]) {
      expect(section(tool)).toMatch(/use stdio only/);
      expect(section(tool)).toMatch(/On HTTP, stop/);
    }
  });
});

describe("skill drift", () => {
  it("reports differing copies and tolerates a missing plugin cache", () => {
    const root = mkdtempSync(join(tmpdir(), "brain-skills-"));
    const writeSkill = (path: string, body: string) => {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, body, "utf8");
    };
    try {
      const bundled = join(root, "bundled");
      const portable = join(root, "portable");
      const plugin = join(root, "plugin");
      writeSkill(join(bundled, "same", "SKILL.md"), "same");
      writeSkill(join(bundled, "different", "SKILL.md"), "reference");
      writeSkill(join(portable, "same", "SKILL.md"), "same");
      writeSkill(join(portable, "different", "SKILL.md"), "portable copy");
      writeSkill(join(plugin, "skills", "same", "SKILL.md"), "same");
      writeSkill(join(plugin, "skills", "different", "SKILL.md"), "plugin copy");

      const drift = skillDrift({ bundled, portable: [portable], plugin });
      expect(drift.map(({ name }) => name)).toEqual(["different"]);
      expect(drift[0]?.locations).toEqual([
        join(bundled, "different", "SKILL.md"),
        join(portable, "different", "SKILL.md"),
        join(plugin, "skills", "different", "SKILL.md"),
      ]);
      expect(
        skillDrift({ bundled, portable: [portable], plugin: join(root, "absent") }),
      ).toEqual([
        {
          name: "different",
          locations: [
            join(bundled, "different", "SKILL.md"),
            join(portable, "different", "SKILL.md"),
          ],
        },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * The clients do not share one skills directory, so a run writes to several.
 *
 * Every directory has to get the same bytes. Two copies that disagree give two
 * clients on one machine different answers for the same tools, and the only
 * symptom is the agent behaving differently depending on which client asked.
 */
describe("installing into more than one directory", () => {
  const dirs = () => [
    mkdtempSync(join(tmpdir(), "brain-skills-a-")),
    mkdtempSync(join(tmpdir(), "brain-skills-b-")),
  ];

  it("puts every skill in every directory it is given", () => {
    const [a, b] = dirs();
    if (!a || !b) throw new Error("unreachable");
    const shipped = readdirSync(bundledSkillsDir()).filter((name) =>
      existsSync(join(bundledSkillsDir(), name, "SKILL.md")),
    );
    expect(shipped.length).toBeGreaterThan(0);

    installSkills(false, [a, b]);
    expect(installedSkills(a).sort()).toEqual(shipped.sort());
    expect(installedSkills(b).sort()).toEqual(shipped.sort());
  });

  it("puts identical bytes in each one", () => {
    const [a, b] = dirs();
    if (!a || !b) throw new Error("unreachable");
    installSkills(false, [a, b]);
    const drift = skillDrift({ portable: [a, b], plugin: undefined });
    expect(drift).toEqual([]);
    for (const name of installedSkills(a)) {
      expect(readFileSync(join(a, name, "SKILL.md"), "utf8")).toBe(
        readFileSync(join(b, name, "SKILL.md"), "utf8"),
      );
    }
  });

  it("reports a drifted copy in any of them", () => {
    const [a, b] = dirs();
    if (!a || !b) throw new Error("unreachable");
    installSkills(false, [a, b]);
    const name = installedSkills(b)[0];
    if (!name) throw new Error("nothing installed");
    writeFileSync(join(b, name, "SKILL.md"), "a different instruction", "utf8");

    const drift = skillDrift({ portable: [a, b], plugin: undefined });
    expect(drift.map((d) => d.name)).toEqual([name]);
    expect(drift[0]?.locations).toContain(join(b, name, "SKILL.md"));
  });

  it("writes nothing on a dry run, in any of them", () => {
    const [a, b] = dirs();
    if (!a || !b) throw new Error("unreachable");
    installSkills(true, [a, b]);
    expect(installedSkills(a)).toEqual([]);
    expect(installedSkills(b)).toEqual([]);
  });

  it("takes its own copies out of every directory", () => {
    const [a, b] = dirs();
    if (!a || !b) throw new Error("unreachable");
    installSkills(false, [a, b]);
    removeSkills(false, [a, b]);
    expect(installedSkills(a)).toEqual([]);
    expect(installedSkills(b)).toEqual([]);
  });

  /** Theirs wins, in each directory independently. */
  it("leaves a skill somebody wrote themselves alone", () => {
    const [a] = dirs();
    if (!a) throw new Error("unreachable");
    const shipped = readdirSync(bundledSkillsDir()).find((name) =>
      existsSync(join(bundledSkillsDir(), name, "SKILL.md")),
    );
    if (!shipped) throw new Error("nothing shipped");
    mkdirSync(join(a, shipped), { recursive: true });
    writeFileSync(join(a, shipped, "SKILL.md"), "mine", "utf8");

    installSkills(false, [a]);
    expect(readFileSync(join(a, shipped, "SKILL.md"), "utf8")).toBe("mine");

    expect(removeSkills(false, [a]).map((r) => r.name)).not.toContain(shipped);
    expect(readFileSync(join(a, shipped, "SKILL.md"), "utf8")).toBe("mine");
  });
});

/**
 * How the memory skills tell an agent to correct a wrong memory. A real Codex
 * session told "these memories are wrong" wrote three near-duplicates that
 * restated correct memories with "prior memories were incorrect", and reported
 * success while every `forget` it tried was cancelled.
 */
describe("correcting a memory", () => {
  const read = (path: string) => readFileSync(join(SKILLS_DIR, path), "utf8");
  const memoryGuide = () => read("brain-memory/references/guide.md");
  const knowledgeGuide = () => read("brain-knowledge/references/guide.md");

  it("forgets the wrong memory and writes a replacement only when none exists", () => {
    const guide = memoryGuide();
    expect(guide).toMatch(
      /If a stored memory already states the right fact, `forget` the wrong one\s+by id, and each of its `collapsed` ids, and stop/,
    );
    expect(guide).toMatch(
      /`replaces`,\s+a list of up to 20 ids \(`"replaces": \["<id>", \.\.\.\]`/,
    );
    expect(guide).not.toMatch(/wrong memory's id as `replaces`/);
    expect(guide).toMatch(/Only if no memory states the right fact, `remember` it/);
    expect(guide).not.toMatch(
      /`remember` the corrected fact as a standalone statement that says what it\s+replaces/,
    );
    expect(knowledgeGuide()).toMatch(
      /If another memory already states the right fact, `forget` the wrong one/,
    );
    expect(knowledgeGuide()).toMatch(/those ids as `"replaces": \["<id>", \.\.\.\]`/);
  });

  it("never writes text about earlier memories being wrong", () => {
    expect(memoryGuide()).toMatch(/Write the fact, never the history/);
    expect(knowledgeGuide()).toMatch(/never that an earlier memory was wrong/);
  });

  it("tells the user when a forget is refused instead of reporting success", () => {
    expect(memoryGuide()).toMatch(/If `forget` is refused,\s+cancelled or fails/);
    expect(memoryGuide()).toMatch(/never say the\s+memory was fixed/);
    expect(knowledgeGuide()).toMatch(/If a `forget` is refused or fails/);
  });

  it("prefers what the user stated over a newer agent record", () => {
    for (const guide of [memoryGuide(), knowledgeGuide()]) {
      expect(guide).toMatch(
        /prefer what the\s+user stated over what an agent\s+recorded/i,
      );
      expect(guide).not.toMatch(/later date|later-dated|prefer the newer/);
    }
  });
});
