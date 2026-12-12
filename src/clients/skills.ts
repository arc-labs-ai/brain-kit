/**
 * Installing the portable skills.
 *
 * ## Why skills at all
 *
 * The MCP server exposes a large tool surface. Tool definitions load on every
 * turn, so a big surface is both a standing context cost and a correctness
 * hazard — an agent handed forty-nine tools and no guidance picks the wrong
 * one. The skill is what turns that surface into a capability: when to store
 * something, when to look, what the answer shapes mean, what never to put in
 * a memory.
 *
 * That is why this installer exists and the MCP package's did not. A server is
 * tools; a setup tool ships tools *and* the knowledge of how to use them.
 *
 * ## Which directories a run writes to
 *
 * Each client names its own personal skills directory, and the registry
 * carries it — see `SkillSurface` in `targets.ts`. In practice that is two
 * directories: the cross-tool `~/.agents/skills`, which Codex, Cursor,
 * Windsurf, Gemini CLI and Warp all read, and `~/.copilot/skills`, which is
 * the only personal location VS Code's Copilot harness reads. Claude Code
 * takes neither: its plugin carries the same skills, versioned with it.
 *
 * Every directory gets the same bytes. Two copies that disagree would give
 * two clients on one machine different answers for the same tools, which is
 * what `skillDrift` exists to catch.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { zipDirectory } from "../fs/zip.js";

/**
 * Where this package's own skills live on disk.
 *
 * Resolved from this module's URL, not from `process.cwd()` or `argv[1]`: the
 * bin is installed as a symlink, so both of those point somewhere unrelated to
 * the package's files.
 */
export function bundledSkillsDir(): string {
  // dist/clients/skills.js → ../../skills
  return join(dirname(fileURLToPath(import.meta.url)), "..", "..", "skills");
}

export type SkillDrift = {
  name: string;
  locations: string[];
};

type SkillDriftPaths = {
  bundled?: string;
  /** The delivered skills directories to compare against the shipped copy. */
  portable: string[];
  /** The folder Claude Code loads the plugin from; undefined when none is installed. */
  plugin: string | undefined;
};

/**
 * Find delivered skill copies whose instructions differ from the shipped copy.
 *
 * A client can otherwise appear healthy while its users receive different
 * answers for the same tool, depending only on which copy it loaded.
 */
export function skillDrift(paths: SkillDriftPaths): SkillDrift[] {
  const reference = paths.bundled ?? bundledSkillsDir();
  let names: string[];
  try {
    names = readdirSync(reference);
  } catch {
    return [];
  }

  const drift: SkillDrift[] = [];
  for (const name of names) {
    const skill = join(reference, name);
    if (!isSkill(skill)) continue;

    const referenceBytes = readBytes(join(skill, "SKILL.md"));
    if (!referenceBytes) continue;
    const copies = [
      ...paths.portable.map((dir) => join(dir, name, "SKILL.md")),
      ...(paths.plugin ? [join(paths.plugin, "skills", name, "SKILL.md")] : []),
    ];
    const differing = copies.filter((path) => {
      const bytes = readBytes(path);
      return bytes !== undefined && !bytesEqual(referenceBytes, bytes);
    });
    if (differing.length > 0) {
      drift.push({ name, locations: [join(skill, "SKILL.md"), ...differing] });
    }
  }
  return drift;
}

export type SkillResult = {
  name: string;
  status: "installed" | "updated" | "removed" | "skipped" | "failed";
  detail: string;
};

/**
 * A marker file written beside each skill we install.
 *
 * Without it there is no way to tell a skill this tool put there from one the
 * user wrote by hand under the same name — and that distinction decides
 * whether overwriting it is an update or data loss.
 */
const MARKER = ".brain-installed";

/** Install every bundled skill into each of `dirs`. */
export function installSkills(dryRun: boolean, dirs: string[]): SkillResult[] {
  const source = bundledSkillsDir();
  if (!existsSync(source)) return [];
  return dirs.flatMap((dir) => installInto(source, dir, dryRun));
}

function installInto(source: string, target: string, dryRun: boolean): SkillResult[] {
  const results: SkillResult[] = [];

  for (const name of readdirSync(source)) {
    const from = join(source, name);
    if (!isSkill(from)) continue;
    const to = join(target, name);
    const existed = existsSync(to);

    if (existed && !isOurs(to)) {
      // Someone has a skill of their own under this name. Theirs wins; saying
      // so is more useful than silently replacing it or silently doing nothing.
      results.push({
        name,
        status: "skipped",
        detail: `${to} already exists and was not installed by us — left alone`,
      });
      continue;
    }

    if (dryRun) {
      results.push({
        name,
        status: "skipped",
        detail: `would ${existed ? "update" : "install"} ${to}`,
      });
      continue;
    }

    try {
      // Replace wholesale rather than merge: a skill is a directory of files
      // that version together, and a half-updated one is a skill whose
      // SKILL.md references a reference file that is no longer there.
      if (existed) rmSync(to, { recursive: true, force: true });
      mkdirSync(dirname(to), { recursive: true });
      cpSync(from, to, { recursive: true });
      writeMarker(to);
      results.push({
        name,
        status: existed ? "updated" : "installed",
        detail: to,
      });
    } catch (err) {
      results.push({ name, status: "failed", detail: String(err) });
    }
  }
  return results;
}

/**
 * Remove only the skills this tool installed.
 *
 * The marker file is the whole of the decision. A skill somebody wrote
 * themselves under one of our names has no marker, so it is not ours to
 * delete — and since `installSkills` refuses to overwrite an unmarked skill in
 * the first place, an unmarked one here was never ours to begin with.
 */
export function removeSkills(dryRun: boolean, dirs: string[]): SkillResult[] {
  return dirs.flatMap((dir) => removeFrom(dir, dryRun));
}

function removeFrom(target: string, dryRun: boolean): SkillResult[] {
  if (!existsSync(target)) return [];
  const results: SkillResult[] = [];
  for (const name of readdirSync(target)) {
    const path = join(target, name);
    if (!isSkill(path) || !isOurs(path)) continue;
    if (dryRun) {
      results.push({ name, status: "skipped", detail: `would remove ${path}` });
      continue;
    }
    try {
      rmSync(path, { recursive: true, force: true });
      results.push({ name, status: "removed", detail: `removed ${path}` });
    } catch (err) {
      results.push({ name, status: "failed", detail: String(err) });
    }
  }
  return results;
}

/**
 * Build `<dir>/<skill>.zip` for every bundled skill, each holding the skill's
 * folder at its top level, which is the layout Claude's skill upload takes.
 * An archive whose bytes are already current is left as it is.
 */
export function packageSkills(dryRun: boolean, dir: string): SkillResult[] {
  const source = bundledSkillsDir();
  const results: SkillResult[] = [];
  for (const name of readdirSync(source)) {
    const from = join(source, name);
    if (!isSkill(from)) continue;
    const to = join(dir, `${name}.zip`);
    try {
      const archive = zipDirectory(from, name);
      const current = existsSync(to) ? readFileSync(to) : undefined;
      if (current?.equals(archive)) {
        results.push({ name, status: "skipped", detail: `${to} is current` });
        continue;
      }
      const verb = current ? "update" : "build";
      if (dryRun) {
        results.push({ name, status: "skipped", detail: `would ${verb} ${to}` });
        continue;
      }
      mkdirSync(dir, { recursive: true });
      const temp = `${to}.${process.pid}.tmp`;
      writeFileSync(temp, archive);
      renameSync(temp, to);
      results.push({
        name,
        status: current ? "updated" : "installed",
        detail: `${current ? "updated" : "built"} ${to}`,
      });
    } catch (err) {
      results.push({ name, status: "failed", detail: `${to}: ${String(err)}` });
    }
  }
  return results;
}

/** Remove the archives `packageSkills` builds, and `dir` once it is empty. */
export function removeSkillArchives(dryRun: boolean, dir: string): SkillResult[] {
  if (!existsSync(dir)) return [];
  const results: SkillResult[] = [];
  for (const name of readdirSync(bundledSkillsDir())) {
    const path = join(dir, `${name}.zip`);
    if (!existsSync(path)) continue;
    if (dryRun) {
      results.push({ name, status: "skipped", detail: `would remove ${path}` });
      continue;
    }
    try {
      rmSync(path, { force: true });
      results.push({ name, status: "removed", detail: `removed ${path}` });
    } catch (err) {
      results.push({ name, status: "failed", detail: String(err) });
    }
  }
  if (!dryRun && readdirSync(dir).length === 0)
    rmSync(dir, { recursive: true, force: true });
  return results;
}

/** Which of our skills are installed in `dir`, for `doctor`. */
export function installedSkills(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => {
    const path = join(dir, name);
    return isSkill(path) && isOurs(path);
  });
}

/** A skill is a directory with a `SKILL.md` in it — the format's whole rule. */
function isSkill(path: string): boolean {
  try {
    return statSync(path).isDirectory() && existsSync(join(path, "SKILL.md"));
  } catch {
    return false;
  }
}

function readBytes(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

function bytesEqual(left: Buffer, right: Buffer): boolean {
  return (
    left.length === right.length && left.every((byte, index) => byte === right[index])
  );
}

function isOurs(path: string): boolean {
  return existsSync(join(path, MARKER));
}

function writeMarker(path: string): void {
  // Content is for a human who finds the file and wonders what wrote it.
  const note = `Installed by @brain-db/cli. Safe to delete; it only marks this
skill as ours, so a later run knows it may replace it rather than
overwriting something you wrote.
`;
  try {
    writeFileSync(join(path, MARKER), note, "utf8");
  } catch {
    // A missing marker means the next run treats this skill as the user's and
    // leaves it alone — the safe direction.
  }
}

/** The `name:` of a skill's SKILL.md, for reporting. */
export function skillName(path: string): string | undefined {
  try {
    const raw = readFileSync(join(path, "SKILL.md"), "utf8");
    return /^name:\s*(\S+)\s*$/m.exec(raw)?.[1];
  } catch {
    return undefined;
  }
}
