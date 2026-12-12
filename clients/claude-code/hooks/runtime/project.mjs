// @ts-check
/**
 * Which Brain spaces a session addresses, and which user it is about.
 *
 * A project is one Brain space, addressed by a slug:
 *  1. A `.brain/project` file, `{"space":"<slug>"}`, meant to be committed so
 *     a team shares the space. The nearest one walking up from the working
 *     directory wins, so a package or a work-tree root chooses its own
 *     granularity.
 *  2. In a git repository (the innermost one containing the working
 *     directory; a linked worktree counts as its main repository): the space
 *     recorded for it in the local registry, else one derived from the
 *     `origin` remote (`host/owner/repo`), else from the root commit, then
 *     recorded. A directory the repository ignores is not part of it.
 *  3. Any other folder: a random space recorded for its path, created the
 *     first time something is stored there.
 * The home directory, the filesystem root and the system temp folders are no
 * project.
 *
 * Every user also has a personal space, `me-<hash of the subject>`, for
 * preferences and conventions that hold across projects.
 *
 * That routing needs a namespace key, which may address and create any space
 * in its namespace. A space key reaches only the space it is bound to, named
 * by the `brain_space` option: every session addresses that one space, for
 * project and personal memory alike, in any folder. A project pinned to
 * another space cannot be served by such a key, and is refused by name.
 *
 * The subject is one stable id per user, sent with every write and recall so
 * extraction can attach entities to someone: the `subject` option when set,
 * else a hash of the git `user.email`, else a hash of the OS user name. An
 * email is never sent.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { claimLocalSpace, lookupProject, recordProject } from "./registry.mjs";

/** Space slug grammar: lowercase `a-z0-9._-`, 1–63 chars, alphanumeric first. */
const SLUG_PATTERN = /^[a-z0-9][a-z0-9._-]{0,62}$/;

/** The pin file, relative to the directory it pins. */
export const PIN_FILE = join(".brain", "project");

/** Subject grammar: 1–256 bytes of visible ASCII. */
const SUBJECT_PATTERN = /^[\x21-\x7e]{1,256}$/;

/** Upper bound on one git query; a slower git counts as no answer. */
const GIT_TIMEOUT_MS = 400;

const MAX_SLUG = 63;

/**
 * @typedef {object} ProjectScope
 * @property {"project" | "none"} kind   "none" for home, `/` and temp folders
 * @property {string | undefined} space  the project's slug; undefined until a
 *   folder outside git first stores something, and always for "none"
 * @property {string} label              a human name for prompts and headings
 * @property {"pin" | "remote" | "commit" | "local" | "key" | "none"} source
 *   "key" when the space is the one a space key is bound to
 * @property {string} [registryKey]      the registry entry, when not pinned
 * @property {string} [root]             where a pin file for this project goes
 */

/** @param {string} s */
function sha256(s) {
  return createHash("sha256").update(s).digest("hex");
}

/**
 * Map any string onto the slug grammar. A value that keeps nothing usable
 * becomes a hash; one longer than 63 chars keeps a prefix plus a hash of the
 * whole, so two long names never share a slug.
 * @param {string} raw
 */
export function toSlug(raw) {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "");
  if (s === "") return `h-${sha256(raw).slice(0, 16)}`;
  if (s.length <= MAX_SLUG) return s;
  const head = s.slice(0, MAX_SLUG - 13).replace(/[^a-z0-9]+$/, "");
  return `${head}-${sha256(raw).slice(0, 12)}`;
}

/**
 * The personal space of `subject`.
 * @param {string} subject
 */
export function personalSpace(subject) {
  return `me-${sha256(subject).slice(0, 16)}`;
}

/**
 * `host/owner/repo` for a remote URL, lowercased, without credentials, port
 * or `.git`. Undefined for a local path or `file://` remote, which names no
 * shared repository.
 * @param {string} url
 */
export function normalizeRemote(url) {
  const u = url.trim();
  let host;
  let path;
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(u);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) {
    let parsed;
    try {
      parsed = new URL(u);
    } catch {
      return undefined;
    }
    if (parsed.protocol === "file:" || parsed.hostname === "") return undefined;
    host = parsed.hostname;
    path = decodeURIComponent(parsed.pathname);
  } else if (scp && !/^[a-z]$/i.test(scp[1] ?? "")) {
    host = scp[1];
    path = scp[2];
  } else {
    return undefined;
  }
  const clean = (path ?? "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .split("/")
    .filter(Boolean)
    .join("/");
  if (!host || clean === "") return undefined;
  return `${host}/${clean}`.toLowerCase();
}

/**
 * @param {string} cwd
 * @param {string[]} args
 * @returns {string | undefined} trimmed stdout, or undefined on any failure
 */
function git(cwd, args) {
  try {
    const out = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: GIT_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    });
    return out.trim();
  } catch {
    return undefined;
  }
}

/** @param {string} p */
function real(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

/**
 * @param {string} dir
 * @param {string} root
 */
function within(dir, root) {
  return dir === root || dir.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** The system temp folders, resolved. */
function tempRoots() {
  return [...new Set([tmpdir(), "/tmp", "/var/tmp", "/var/folders"].map(real))];
}

/**
 * The space a pin file names, or undefined when it names none.
 * @param {string} file
 */
export function readPin(file) {
  try {
    const space = JSON.parse(readFileSync(file, "utf8"))?.space;
    return typeof space === "string" && SLUG_PATTERN.test(space) ? space : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The nearest pin, walking up from `start`, stopping below home and `/`.
 * @param {string} start
 * @param {string} home
 * @returns {{ space: string, dir: string } | undefined}
 */
function nearestPin(start, home) {
  let dir = start;
  for (let i = 0; i < 64; i++) {
    if (dir === home || dirname(dir) === dir) return undefined;
    const file = join(dir, PIN_FILE);
    if (existsSync(file)) {
      const space = readPin(file);
      if (space) return { space, dir };
    }
    dir = dirname(dir);
  }
  return undefined;
}

/**
 * The repository `start` belongs to, or undefined when it is in none, in one
 * rooted at home or `/`, or in a directory the repository ignores.
 * @param {string} start
 * @param {string} home
 * @returns {{ main: string, toplevel: string, commonDir: string } | undefined}
 */
function repository(start, home) {
  const out = git(start, ["rev-parse", "--show-toplevel", "--git-common-dir"]);
  if (!out) return undefined;
  const [top, common] = out.split("\n");
  if (!top || !common) return undefined;
  const toplevel = real(top);
  const commonDir = real(resolve(start, common));
  // A linked worktree shares the main repository's `.git`, whose parent is
  // the main worktree. Any other layout (bare, submodule) keeps its top level.
  const main = basename(commonDir) === ".git" ? dirname(commonDir) : toplevel;
  if (main === home || dirname(main) === main) return undefined;
  if (
    start !== toplevel &&
    git(toplevel, ["check-ignore", "-q", "--", start]) !== undefined
  ) {
    return undefined;
  }
  return { main, toplevel, commonDir };
}

/**
 * The derived space of a repository, without consulting the registry.
 * @param {string} main
 * @returns {{ space: string, source: "remote" | "commit", label: string } | undefined}
 */
function deriveRepoSpace(main) {
  const remote = git(main, ["config", "--get", "remote.origin.url"]);
  const id = remote ? normalizeRemote(remote) : undefined;
  if (id !== undefined) {
    return {
      space: toSlug(id.replaceAll("/", "_")),
      source: "remote",
      label: id.split("/").pop() ?? basename(main),
    };
  }
  const roots = git(main, ["rev-list", "--max-parents=0", "HEAD"]);
  const root = roots?.split("\n").filter(Boolean).sort()[0];
  if (root && /^[0-9a-f]{40,64}$/.test(root)) {
    return { space: `git-${root.slice(0, 16)}`, source: "commit", label: basename(main) };
  }
  return undefined;
}

/**
 * Resolve the project a working directory belongs to, recording a derived
 * space in the registry.
 * @param {object} where
 * @param {string | undefined} where.cwd        the session's current directory
 * @param {string | undefined} where.projectDir `CLAUDE_PROJECT_DIR`
 * @param {object} ctx
 * @param {string} ctx.dataDir                  holds the registry
 * @param {string} [ctx.home]
 * @param {number} [ctx.now]
 * @returns {ProjectScope}
 */
export function resolveProject(where, ctx) {
  const home = real(ctx.home ?? homedir());
  const now = ctx.now ?? Date.now();
  const start = real(where.cwd || where.projectDir || process.cwd());
  const none = /** @type {ProjectScope} */ ({
    kind: "none",
    space: undefined,
    label: "no project",
    source: "none",
  });
  if (start === home || dirname(start) === start) return none;
  if (tempRoots().some((root) => within(start, root))) return none;

  const pin = nearestPin(start, home);
  if (pin) {
    return {
      kind: "project",
      space: pin.space,
      label: pin.space,
      source: "pin",
      root: pin.dir,
    };
  }

  const repo = existsSync(start) ? repository(start, home) : undefined;
  if (repo) {
    const registryKey = `git:${repo.commonDir}`;
    const known = lookupProject(ctx.dataDir, registryKey);
    const label = basename(repo.main) || "project";
    if (known) {
      return {
        kind: "project",
        space: known.space,
        label,
        source: known.source,
        registryKey,
        root: repo.toplevel,
      };
    }
    const derived = deriveRepoSpace(repo.main);
    if (derived) {
      const entry = recordProject(
        ctx.dataDir,
        registryKey,
        derived.space,
        derived.source,
        now,
      );
      return {
        kind: "project",
        space: entry.space,
        label: derived.label,
        source: entry.source,
        registryKey,
        root: repo.toplevel,
      };
    }
    return localScope(ctx.dataDir, repo.main, repo.toplevel);
  }
  return localScope(ctx.dataDir, start, start);
}

/**
 * A project known only by where it is on this machine.
 * @param {string} dataDir
 * @param {string} dir
 * @param {string} root
 * @returns {ProjectScope}
 */
function localScope(dataDir, dir, root) {
  const registryKey = `path:${dir}`;
  return {
    kind: "project",
    space: lookupProject(dataDir, registryKey)?.space,
    label: basename(dir) || "project",
    source: "local",
    registryKey,
    root,
  };
}

/**
 * The project's space, creating a local one when it has none yet; undefined
 * for no project.
 * @param {ProjectScope} scope
 * @param {string} dataDir
 * @param {number} [now]
 */
export function claimProjectSpace(scope, dataDir, now = Date.now()) {
  if (scope.kind === "none") return undefined;
  if (scope.space !== undefined) return scope.space;
  if (scope.registryKey === undefined) return undefined;
  const name =
    toSlug(scope.label)
      .slice(0, 40)
      .replace(/[^a-z0-9]+$/, "") || "dir";
  scope.space = claimLocalSpace(dataDir, scope.registryKey, name, now);
  return scope.space;
}

/**
 * @typedef {object} KeySpaces
 * @property {ProjectScope} project      the project, addressed in the space the key reaches
 * @property {string} personal           the space personal memory goes to
 * @property {string} [refusal]          set when the key cannot reach this project's space
 */

/**
 * The spaces a session addresses with its key. With no bound space (a
 * namespace key) they are the folder's project space and `subject`'s personal
 * space. With a bound space (a space key) both are that space, and the project
 * keeps its label; a project pinned to another space gets a `refusal` instead,
 * because the key cannot reach the space the pin names.
 * @param {ProjectScope} project
 * @param {string} subject
 * @param {string | undefined} bound  the space the key is bound to
 * @returns {KeySpaces}
 */
export function keySpaces(project, subject, bound) {
  if (bound === undefined) return { project, personal: personalSpace(subject) };
  const scope = /** @type {ProjectScope} */ ({
    kind: "project",
    space: bound,
    label: project.kind === "project" ? project.label : bound,
    source: "key",
    ...(project.root === undefined ? {} : { root: project.root }),
  });
  if (project.source === "pin" && project.space !== bound) {
    return {
      project: scope,
      personal: bound,
      refusal: `${join(project.root ?? "", PIN_FILE)} pins space "${project.space}", but the key reaches only space "${bound}". Connect with a key for "${project.space}", or remove the pin`,
    };
  }
  return { project: scope, personal: bound };
}

/**
 * The stable per-user subject.
 * @param {string | undefined} option  the `subject` plugin option
 * @param {object} [env]
 * @param {string} [env.home]
 * @param {string} [env.user]          the OS user name
 * @returns {string}
 */
export function resolveSubject(option, env = {}) {
  const named = option?.trim();
  if (named)
    return SUBJECT_PATTERN.test(named) ? named : `u-${sha256(named).slice(0, 24)}`;
  const email = git(env.home ?? homedir(), ["config", "--get", "user.email"]);
  if (email) return `u-${sha256(`email:${email.trim().toLowerCase()}`).slice(0, 24)}`;
  let user = env.user;
  if (user === undefined) {
    try {
      user = userInfo().username;
    } catch {
      user = "";
    }
  }
  return `u-${sha256(`os:${user}`).slice(0, 24)}`;
}
