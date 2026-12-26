import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BRAIN_INSTRUCTIONS,
  installInstructions,
  instructionsFile,
  removeInstructions,
} from "../src/clients/instructions.js";

describe("the standing Brain instruction", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "brain-instructions-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("CODEX_HOME", join(home, ".codex"));
    vi.stubEnv("COPILOT_HOME", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("names the file each client reads every session", () => {
    expect(instructionsFile("codex")).toBe(join(home, ".codex", "AGENTS.md"));
    expect(instructionsFile("gemini-cli")).toBe(join(home, ".gemini", "GEMINI.md"));
    expect(instructionsFile("cursor")).toBeUndefined();
    mkdirSync(join(home, ".codex"), { recursive: true });
    writeFileSync(join(home, ".codex", "AGENTS.override.md"), "mine\n");
    expect(instructionsFile("codex")).toBe(join(home, ".codex", "AGENTS.override.md"));
  });

  it("adds the block once, keeps the user's text and removes only the block", () => {
    const path = join(home, ".gemini", "GEMINI.md");
    mkdirSync(join(home, ".gemini"));
    writeFileSync(path, "# My rules\n\nUse pnpm.\n");

    expect(installInstructions(path, true).status).toBe("skipped");
    expect(readFileSync(path, "utf8")).toBe("# My rules\n\nUse pnpm.\n");

    expect(installInstructions(path, false).status).toBe("installed");
    const once = readFileSync(path, "utf8");
    expect(once).toBe(`# My rules\n\nUse pnpm.\n\n${BRAIN_INSTRUCTIONS}\n`);
    expect(installInstructions(path, false).status).toBe("skipped");
    expect(readFileSync(path, "utf8")).toBe(once);

    expect(removeInstructions(path, false)?.status).toBe("removed");
    expect(readFileSync(path, "utf8")).toBe("# My rules\n\nUse pnpm.\n");
    expect(removeInstructions(path, false)).toBeUndefined();
  });

  it("creates a missing file and deletes it again when only the block was in it", () => {
    const path = join(home, ".codex", "AGENTS.md");
    expect(installInstructions(path, false).status).toBe("installed");
    expect(readFileSync(path, "utf8")).toBe(`${BRAIN_INSTRUCTIONS}\n`);
    expect(removeInstructions(path, false)?.status).toBe("removed");
    expect(existsSync(path)).toBe(false);
  });

  it("tells the agent to recall and remember without being asked", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(/without being asked/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/`recall`/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/`remember`/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/\{"query": /);
    expect(BRAIN_INSTRUCTIONS).toMatch(/\{"content": /);
    expect(BRAIN_INSTRUCTIONS.length).toBeLessThan(1500);
  });

  it("directs other operations and degraded recall to the skills", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /Load the relevant `brain-\*` skill for other operations or degraded recall/,
    );
  });

  it("refreshes the block in place and preserves surrounding text byte for byte", () => {
    const path = join(home, ".codex", "AGENTS.md");
    mkdirSync(join(home, ".codex"));
    const before = "# My rules\n\n\n";
    const after = "\n\n  More user instructions.\n\n\n";
    writeFileSync(
      path,
      before + BRAIN_INSTRUCTIONS.replace("Brain memory", "Old heading") + after,
    );
    expect(installInstructions(path, false).status).toBe("updated");
    expect(readFileSync(path, "utf8")).toBe(before + BRAIN_INSTRUCTIONS + after);
    expect(installInstructions(path, false).status).toBe("skipped");
  });

  it("refuses an incomplete managed block without modifying the file", () => {
    const path = join(home, ".codex", "AGENTS.md");
    mkdirSync(join(home, ".codex"));
    const incomplete = `${BRAIN_INSTRUCTIONS.split("\n")[0]}\n# Keep\n`;
    writeFileSync(path, incomplete);
    expect(installInstructions(path, false).status).toBe("failed");
    expect(readFileSync(path, "utf8")).toBe(incomplete);
  });

  it("recalls the topic and the project's conventions when a task starts, small", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(/When a task starts, `recall` twice in one turn/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/"max_results": 5/);
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /the same for "project conventions: package manager, test and build commands"/,
    );
    expect(BRAIN_INSTRUCTIONS).toMatch(/only if the task changes direction/);
  });

  it("uses recalled conventions in place of code, but checks a claim about the code first", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /Recalled conventions and decisions replace re-reading code/,
    );
    expect(BRAIN_INSTRUCTIONS).toMatch(/A claim about the code is a lead:\*\* verify it/);
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /if the code disagrees, tell the user and offer to fix or `forget` it/,
    );
    expect(BRAIN_INSTRUCTIONS).not.toMatch(/facts are true/);
  });

  it("never passes a memory's reason off as the user's words", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /A memory's reason is not the user's words unless it says so/,
    );
  });

  it("prefers what the user said over a newer agent record, and asks when unclear", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /If memories disagree, the user's word beats an agent's record, even if older; ask if unclear/,
    );
    expect(BRAIN_INSTRUCTIONS).not.toMatch(/later-dated|prefer the newer|later date/);
  });

  it("tells the user when a Brain call fails or is refused", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /If a Brain call fails or is refused, tell the user; never claim success/,
    );
  });

  it("saves only a few facts that stay true for the next fresh session", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /After work, \*\*save only facts that stay true for the next fresh session/,
    );
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /\(conventions, where things live, decisions with reasons\), one or two recall missed/,
    );
    expect(BRAIN_INSTRUCTIONS).not.toMatch(/When the task ends, remember/);
    expect(BRAIN_INSTRUCTIONS).not.toMatch(/commands? (that|verified to) work/);
  });

  it("never saves the session's own change, a task status or a run's result", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /Never save your own change, a task status or a run's result\*\* \("fixed", "tests passed"\); git records those/,
    );
  });

  it("corrects by forgetting, and writes a replacement only when none exists", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /Wrong memory:\*\* `forget` it and its `collapsed` ids/,
    );
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /if none states the right fact, `remember` it with `"replaces": \[ids\]`/,
    );
    expect(BRAIN_INSTRUCTIONS).not.toMatch(/wrong id as `replaces`/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/Never write that earlier memories were wrong/);
  });

  it("stays near 350 tokens, since it is resent with every model call", () => {
    // Measured 2026-12-12: 1,468 characters, 350 o200k / 350 cl100k tokens
    // (about 4.2 characters per token). 1,480 characters keeps it at 350.
    expect(BRAIN_INSTRUCTIONS.length).toBeLessThanOrEqual(1480);
  });
});
