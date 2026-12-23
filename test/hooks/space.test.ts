import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runHook } from "../../clients/claude-code/hooks/events/index.mjs";
import {
  claimProjectSpace,
  loadConfig,
  normalizeRemote,
  personalSpace,
  resolveProject,
  resolveSubject,
  silentLogger,
  toSlug,
} from "../../clients/claude-code/hooks/runtime/index.mjs";
import { recallAnswer } from "./recall-answer.js";

/** Temp repos live in the work tree's scratchpad, which no repo tracks. */
const SCRATCH = join(__dirname, "../../../.work/scratchpad/brain-kit-fix");
const HOOKS = join(__dirname, "../../clients/claude-code/hooks");

let root: string;
let home: string;
let dataDir: string;

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.test",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

function repo(dir: string, remote?: string) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  writeFileSync(join(dir, "README"), dir);
  git(dir, "add", "README");
  git(dir, "commit", "-q", "-m", "init");
  if (remote) git(dir, "remote", "add", "origin", remote);
  return realpathSync(dir);
}

const resolveAt = (cwd: string) =>
  resolveProject({ cwd, projectDir: undefined }, { dataDir, home });

beforeAll(() => {
  mkdirSync(SCRATCH, { recursive: true });
  root = realpathSync(mkdtempSync(join(SCRATCH, "run-")));
  home = join(root, "home");
  mkdirSync(home);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  dataDir = mkdtempSync(join(root, "data-"));
});

describe("project space resolution", () => {
  it("derives the slug from the origin remote, in any URL form", () => {
    for (const url of [
      "https://github.com/Arc-Labs-AI/Brain-Kit.git",
      "git@github.com:arc-labs-ai/brain-kit.git",
      "ssh://git@github.com:22/arc-labs-ai/brain-kit",
      "https://user:secret@github.com/arc-labs-ai/brain-kit/",
    ]) {
      expect(normalizeRemote(url)).toBe("github.com/arc-labs-ai/brain-kit");
    }
    expect(normalizeRemote("/srv/git/x.git")).toBeUndefined();
    expect(normalizeRemote("file:///srv/git/x.git")).toBeUndefined();

    const dir = repo(join(root, "remote"), "git@github.com:Arc-Labs-AI/brain-kit.git");
    const scope = resolveAt(dir);
    expect(scope).toMatchObject({
      kind: "project",
      space: "github.com_arc-labs-ai_brain-kit",
      source: "remote",
      label: "brain-kit",
    });
    expect(resolveAt(join(dir, ".git", ".."))).toMatchObject({ space: scope.space });
  });

  it("uses the root commit without a remote, and keeps the recorded space after a remote is added", () => {
    const dir = repo(join(root, "no-remote"));
    const rootCommit = git(dir, "rev-list", "--max-parents=0", "HEAD");
    const scope = resolveAt(dir);
    expect(scope).toMatchObject({
      source: "commit",
      space: `git-${rootCommit.slice(0, 16)}`,
    });
    git(dir, "remote", "add", "origin", "https://github.com/acme/renamed.git");
    expect(resolveAt(dir)).toMatchObject({ space: scope.space, source: "commit" });
  });

  it("maps a linked worktree to its main repository", () => {
    const main = repo(join(root, "wt-main"), "https://gitlab.com/acme/group/app.git");
    const wt = join(root, "wt-linked");
    git(main, "worktree", "add", "-q", wt);
    const a = resolveAt(main);
    const b = resolveAt(wt);
    expect(a.space).toBe("gitlab.com_acme_group_app");
    expect(b.space).toBe(a.space);
    expect(b.root).toBe(realpathSync(wt));
  });

  it("resolves a nested repository to the innermost git root, and an ignored folder to itself", () => {
    const outer = repo(join(root, "outer"), "https://github.com/acme/outer.git");
    writeFileSync(join(outer, ".gitignore"), "scratch/\n");
    const inner = repo(
      join(outer, "packages", "inner"),
      "https://github.com/acme/inner.git",
    );
    mkdirSync(join(inner, "src"), { recursive: true });
    expect(resolveAt(join(inner, "src")).space).toBe("github.com_acme_inner");
    mkdirSync(join(outer, "docs"), { recursive: true });
    expect(resolveAt(join(outer, "docs")).space).toBe("github.com_acme_outer");
    const scratch = join(outer, "scratch", "demo");
    mkdirSync(scratch, { recursive: true });
    expect(resolveAt(scratch)).toMatchObject({
      source: "local",
      label: "demo",
      space: undefined,
    });
  });

  it("gives a folder outside git a random space on first store, then keeps it", () => {
    const dir = join(root, "notes");
    mkdirSync(dir, { recursive: true });
    const scope = resolveAt(dir);
    expect(scope).toMatchObject({ kind: "project", source: "local", space: undefined });
    const space = claimProjectSpace(scope, dataDir);
    expect(space).toMatch(/^notes-[0-9a-f]{12}$/);
    expect(resolveAt(dir).space).toBe(space);
    expect(claimProjectSpace(resolveAt(dir), dataDir)).toBe(space);
  });

  it("lets the nearest .brain/project pin win", () => {
    const outer = repo(join(root, "pinned"), "https://github.com/acme/mono.git");
    mkdirSync(join(outer, ".brain"));
    writeFileSync(join(outer, ".brain", "project"), '{"space":"mono"}');
    const pkg = join(outer, "packages", "web");
    mkdirSync(join(pkg, ".brain"), { recursive: true });
    writeFileSync(join(pkg, ".brain", "project"), '{"space":"mono-web"}');
    mkdirSync(join(outer, "packages", "api"), { recursive: true });
    expect(resolveAt(pkg)).toMatchObject({ space: "mono-web", source: "pin" });
    expect(resolveAt(join(outer, "packages", "api"))).toMatchObject({
      space: "mono",
      source: "pin",
    });
    writeFileSync(join(pkg, ".brain", "project"), '{"space":"Not A Slug"}');
    expect(resolveAt(pkg).space).toBe("mono");
  });

  it("gives home, / and temp folders no project", () => {
    expect(resolveAt(home).kind).toBe("none");
    expect(resolveAt("/").kind).toBe("none");
    const tmp = mkdtempSync(join(tmpdir(), "brain-space-"));
    try {
      repo(tmp, "https://github.com/acme/tmp.git");
      expect(resolveAt(tmp).kind).toBe("none");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("keeps every slug within the space grammar", () => {
    for (const raw of ["", "---", "A B/C", "x".repeat(200), "github.com/a/b"]) {
      expect(toSlug(raw)).toMatch(/^[a-z0-9][a-z0-9._-]{0,62}$/);
    }
    expect(toSlug("x".repeat(200))).not.toBe(toSlug(`${"x".repeat(199)}y`));
  });

  it("pins the resolved space with the pin script", () => {
    const dir = repo(join(root, "to-pin"), "https://github.com/acme/to-pin.git");
    const run = () =>
      spawnSync(process.execPath, [join(HOOKS, "brain", "pin.mjs"), dataDir, dir], {
        encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: home },
      });
    const first = run();
    expect(first.status).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, ".brain", "project"), "utf8"))).toEqual({
      space: "github.com_acme_to-pin",
    });
    expect(run().status).toBe(1);
  });
});

describe("subject", () => {
  it("uses the option as given, and hashes anything that is not visible ASCII", () => {
    expect(resolveSubject("alice")).toBe("alice");
    expect(resolveSubject("ali ce")).toMatch(/^u-[0-9a-f]{24}$/);
  });

  it("hashes the git user.email and never returns it", () => {
    const gitconfig = join(home, "gitconfig");
    writeFileSync(gitconfig, "[user]\n\temail = Someone@Example.test\n");
    const saved = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = gitconfig;
    try {
      const subject = resolveSubject(undefined, { home });
      expect(subject).toMatch(/^u-[0-9a-f]{24}$/);
      expect(subject).not.toContain("example");
      writeFileSync(gitconfig, "[user]\n\temail = someone@example.test\n");
      expect(resolveSubject(undefined, { home })).toBe(subject);
    } finally {
      if (saved === undefined) Reflect.deleteProperty(process.env, "GIT_CONFIG_GLOBAL");
      else process.env.GIT_CONFIG_GLOBAL = saved;
    }
  });

  it("falls back to a hash of the OS user", () => {
    const saved = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = join(home, "missing-gitconfig");
    const savedSystem = process.env.GIT_CONFIG_NOSYSTEM;
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    try {
      const a = resolveSubject(undefined, { home, user: "dev" });
      expect(a).toMatch(/^u-[0-9a-f]{24}$/);
      expect(resolveSubject(undefined, { home, user: "other" })).not.toBe(a);
    } finally {
      if (saved === undefined) Reflect.deleteProperty(process.env, "GIT_CONFIG_GLOBAL");
      else process.env.GIT_CONFIG_GLOBAL = saved;
      if (savedSystem === undefined)
        Reflect.deleteProperty(process.env, "GIT_CONFIG_NOSYSTEM");
      else process.env.GIT_CONFIG_NOSYSTEM = savedSystem;
    }
  });
});

type Call = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
};

function fakeBrain(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const call = {
      url: String(url),
      method: String(init.method),
      headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    return respond(call);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const hits = (prefix: string, n: number) =>
  recallAnswer(
    Array.from({ length: n }, (_, i) => ({
      memory_id: `${prefix}${i}`,
      text: `${prefix} memory ${i}`,
      similarity_score: 0.9 - i / 100,
    })),
  );

function cfg(env: Record<string, string> = {}) {
  return loadConfig({
    CLAUDE_PLUGIN_OPTION_API_KEY: "test-key",
    CLAUDE_PLUGIN_OPTION_BRAIN_URL: "http://brain.test/",
    CLAUDE_PLUGIN_OPTION_SUBJECT: "user-1",
    CLAUDE_PLUGIN_DATA: dataDir,
    BRAIN_HOOKS_TIMEOUT_MS: "300",
    ...env,
  });
}

const stdin = (v: unknown) => Readable.from([Buffer.from(JSON.stringify(v))]);

describe("headers", () => {
  it("recalls the project and personal spaces in parallel, as the subject, project first", async () => {
    const dir = repo(join(root, "headers"), "https://github.com/acme/headers.git");
    const { calls, fetchImpl } = fakeBrain((c) =>
      json(
        200,
        c.headers["x-brain-space"] === "github.com_acme_headers"
          ? hits("p", 2)
          : hits("m", 2),
      ),
    );
    const out = await runHook(
      "session-start",
      undefined,
      cfg(),
      stdin({ session_id: "h1", cwd: dir, source: "startup" }),
      { fetchImpl, log: silentLogger, env: { HOME: home } },
    );
    // One conventions recall and one standing recall per space.
    expect(calls.map((c) => c.headers["x-brain-space"]).sort()).toEqual(
      [
        "github.com_acme_headers",
        "github.com_acme_headers",
        personalSpace("user-1"),
        personalSpace("user-1"),
      ].sort(),
    );
    for (const c of calls) {
      expect(c.url).toBe("http://brain.test/v1/recall");
      expect(c.headers["x-brain-subject"]).toBe("user-1");
      expect(c.headers.authorization).toBe("Bearer test-key");
      expect(c.headers).not.toHaveProperty("x-brain-agent");
    }
    const parsed = JSON.parse(out);
    const ctx: string = parsed.hookSpecificOutput.additionalContext;
    expect(ctx.indexOf("- p memory 0")).toBeGreaterThan(-1);
    expect(ctx.indexOf("- p memory 0")).toBeLessThan(ctx.indexOf("- m memory 0"));
    expect(ctx).toContain("Your personal memory from Brain");
    expect(parsed.systemMessage).toContain("/brain-pin");
  });

  it("offers the pin once per project", async () => {
    const dir = repo(join(root, "offer"), "https://github.com/acme/offer.git");
    const { fetchImpl } = fakeBrain(() => json(200, hits("p", 0)));
    const run = (sid: string) =>
      runHook(
        "session-start",
        undefined,
        cfg(),
        stdin({ session_id: sid, cwd: dir, source: "startup" }),
        {
          fetchImpl,
          log: silentLogger,
          env: { HOME: home },
        },
      );
    expect(JSON.parse(await run("o1")).systemMessage).toContain(
      '"space":"github.com_acme_offer"',
    );
    expect(JSON.parse(await run("o2"))).not.toHaveProperty("systemMessage");
  });

  it("recalls only the personal space outside a project, and nothing for an unclaimed folder's project", async () => {
    const { calls, fetchImpl } = fakeBrain(() => json(200, hits("m", 1)));
    await runHook(
      "prompt",
      undefined,
      cfg(),
      stdin({ session_id: "h2", cwd: home, prompt: "what editor settings do I like?" }),
      {
        fetchImpl,
        log: silentLogger,
        env: { HOME: home },
      },
    );
    const folder = join(root, "plain-folder");
    mkdirSync(folder, { recursive: true });
    await runHook(
      "prompt",
      undefined,
      cfg(),
      stdin({
        session_id: "h3",
        cwd: folder,
        prompt: "what did we decide on the outline?",
      }),
      {
        fetchImpl,
        log: silentLogger,
        env: { HOME: home },
      },
    );
    expect(calls.map((c) => c.headers["x-brain-space"])).toEqual([
      personalSpace("user-1"),
      personalSpace("user-1"),
    ]);
  });
});

describe("a space key", () => {
  const bound = (env: Record<string, string> = {}) =>
    cfg({ CLAUDE_PLUGIN_OPTION_BRAIN_SPACE: "walk-team", ...env });
  const deps = (fetchImpl: typeof fetch) => ({
    fetchImpl,
    log: silentLogger,
    env: { HOME: home },
  });

  it("addresses only its own space, once per hook, in a project with no pin offer", async () => {
    const dir = repo(join(root, "bound"), "https://github.com/acme/bound.git");
    const { calls, fetchImpl } = fakeBrain(() => json(200, hits("w", 2)));
    const start = JSON.parse(
      await runHook(
        "session-start",
        undefined,
        bound({ BRAIN_HOOKS_DISTILL: "off" }),
        stdin({ session_id: "k1", cwd: dir, source: "startup" }),
        deps(fetchImpl),
      ),
    );
    expect(calls.map((c) => c.headers["x-brain-space"])).toEqual([
      "walk-team",
      "walk-team",
    ]);
    const ctx: string = start.hookSpecificOutput.additionalContext;
    expect(ctx).toContain("Standing memory from Brain for bound");
    expect(ctx).toContain("- w memory 0");
    expect(ctx).not.toContain("Your personal memory from Brain");
    expect(start).not.toHaveProperty("systemMessage");

    await runHook(
      "prompt",
      undefined,
      bound(),
      stdin({ session_id: "k1", cwd: dir, prompt: "how do we run the tests here?" }),
      deps(fetchImpl),
    );
    expect(calls.map((c) => c.headers["x-brain-space"])).toEqual([
      "walk-team",
      "walk-team",
      "walk-team",
    ]);
  });

  it("recalls its space outside any project, and stores what the user asks to remember there", async () => {
    const { calls, fetchImpl } = fakeBrain((c) =>
      json(
        200,
        c.url.endsWith("/v1/recall")
          ? hits("w", 0)
          : { memory_id: "9", was_deduplicated: false, ingested_at: "1" },
      ),
    );
    await runHook(
      "prompt",
      undefined,
      bound(),
      stdin({
        session_id: "k2",
        cwd: home,
        prompt: "remember that I prefer tabs over spaces",
      }),
      deps(fetchImpl),
    );
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c.headers["x-brain-space"]).toBe("walk-team");
    expect(calls.some((c) => c.url.endsWith("/v1/memories"))).toBe(true);
  });

  it("refuses by name a project pinned to a space the key cannot reach, without a call", async () => {
    const dir = repo(join(root, "pinned-elsewhere"));
    mkdirSync(join(dir, ".brain"));
    writeFileSync(join(dir, ".brain", "project"), '{"space":"other-team"}');
    const { calls, fetchImpl } = fakeBrain(() => json(200, hits("w", 1)));
    const out = JSON.parse(
      await runHook(
        "session-start",
        undefined,
        bound(),
        stdin({ session_id: "k3", cwd: dir, source: "startup" }),
        deps(fetchImpl),
      ),
    );
    expect(calls).toHaveLength(0);
    expect(out).not.toHaveProperty("hookSpecificOutput");
    expect(out.systemMessage).toBe(
      `Brain memory is off: ${join(dir, ".brain", "project")} pins space "other-team", but the key reaches only space "walk-team". Connect with a key for "other-team", or remove the pin.`,
    );
  });

  it("serves a project pinned to its own space", async () => {
    const dir = repo(join(root, "pinned-same"));
    mkdirSync(join(dir, ".brain"));
    writeFileSync(join(dir, ".brain", "project"), '{"space":"walk-team"}');
    const { calls, fetchImpl } = fakeBrain(() => json(200, hits("w", 1)));
    const out = JSON.parse(
      await runHook(
        "session-start",
        undefined,
        bound(),
        stdin({ session_id: "k4", cwd: dir, source: "startup" }),
        deps(fetchImpl),
      ),
    );
    expect(calls.map((c) => c.headers["x-brain-space"])).toEqual([
      "walk-team",
      "walk-team",
    ]);
    expect(out.hookSpecificOutput.additionalContext).toContain("- w memory 0");
  });
});

describe("down-Brain notice", () => {
  /** A pinned project, so no pin offer joins the notice. */
  const dir = () => {
    const d = repo(join(root, `down-${Math.random().toString(16).slice(2)}`));
    mkdirSync(join(d, ".brain"));
    writeFileSync(join(d, ".brain", "project"), '{"space":"down"}');
    return d;
  };

  it("tells the user once per session and then skips Brain without a call", async () => {
    const cwd = dir();
    const { calls, fetchImpl } = fakeBrain(() =>
      Promise.reject(new TypeError("fetch failed")),
    );
    const run = (event: string, input: object) =>
      runHook(event, undefined, cfg(), stdin({ session_id: "d1", cwd, ...input }), {
        fetchImpl,
        log: silentLogger,
        env: { HOME: home },
      });
    const first = JSON.parse(await run("session-start", { source: "startup" }));
    expect(first.systemMessage).toMatch(
      /^Brain memory is off for now: brain\.test is not reachable/,
    );
    expect(first).not.toHaveProperty("hookSpecificOutput");
    const tried = calls.length;
    // The conventions and standing recalls, each to both spaces, go out together.
    expect(tried).toBe(4);
    expect(await run("prompt", { prompt: "how does the gateway pick a space?" })).toBe(
      "",
    );
    expect(calls.length).toBe(tried);
  });

  it("names a refused key", async () => {
    const cwd = dir();
    const { fetchImpl } = fakeBrain(() =>
      json(401, { code: "unauthorized", detail: "bad key" }),
    );
    const out = await runHook(
      "prompt",
      undefined,
      cfg(),
      stdin({ session_id: "d2", cwd, prompt: "what is the deploy target?" }),
      {
        fetchImpl,
        log: silentLogger,
        env: { HOME: home },
      },
    );
    expect(JSON.parse(out).systemMessage).toBe(
      "Brain memory is off: brain.test rejected the API key.",
    );
  });

  it("names a key bound to one space", async () => {
    const cwd = dir();
    const { fetchImpl } = fakeBrain(() =>
      json(403, {
        code: "scope.space_forbidden",
        detail: "this key is bound to another space",
      }),
    );
    const out = await runHook(
      "prompt",
      undefined,
      cfg(),
      stdin({ session_id: "d3", cwd, prompt: "what is the deploy target?" }),
      {
        fetchImpl,
        log: silentLogger,
        env: { HOME: home },
      },
    );
    const notice: string = JSON.parse(out).systemMessage;
    expect(notice).toContain("the key is bound to one space");
    expect(notice).toContain("set the plugin's brain_space option");
    expect(notice).not.toContain("namespace key");
  });

  it("says when no Brain URL is configured, without a call", async () => {
    const cwd = dir();
    const { calls, fetchImpl } = fakeBrain(() => json(200, hits("p", 1)));
    const out = await runHook(
      "session-start",
      undefined,
      cfg({ CLAUDE_PLUGIN_OPTION_BRAIN_URL: "" }),
      stdin({ session_id: "d4", cwd, source: "startup" }),
      { fetchImpl, log: silentLogger, env: { HOME: home } },
    );
    expect(JSON.parse(out).systemMessage).toContain("no Brain URL is configured");
    expect(calls).toHaveLength(0);
  });

  it("the real entry point stays within its deadline and prints only the notice", () => {
    const cwd = dir();
    const started = Date.now();
    const r = spawnSync(process.execPath, [join(HOOKS, "brain-hook.mjs"), "prompt"], {
      input: JSON.stringify({
        session_id: "d5",
        cwd,
        prompt: "how does the gateway pick a space?",
      }),
      env: {
        PATH: process.env.PATH,
        HOME: home,
        CLAUDE_PLUGIN_OPTION_API_KEY: "test-key",
        CLAUDE_PLUGIN_OPTION_BRAIN_URL: "http://127.0.0.1:9",
        CLAUDE_PLUGIN_DATA: dataDir,
        BRAIN_HOOKS_TIMEOUT_MS: "500",
      },
      encoding: "utf8",
      timeout: 5000,
    });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout).systemMessage).toContain("127.0.0.1:9 is not reachable");
    expect(existsSync(join(dataDir, "hooks.log"))).toBe(true);
    expect(readFileSync(join(dataDir, "hooks.log"), "utf8")).not.toContain("test-key");
  });
});
