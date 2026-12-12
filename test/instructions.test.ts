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

  it("sends only unusual work to the skills", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(/needs no skill file/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/correct or forget a fact \(brain-memory\)/);
  });

  it("recalls once and small, and trusts what it recalls", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(/Recall once, when a task starts/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/"max_results": 5/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/only when the task changes direction/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/Recalled project facts are true/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/open only the files you will change/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/say memory was unavailable/);
  });

  it("saves only a few facts that stay true for the next fresh session", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /Save only facts that stay true for the next fresh session/,
    );
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /conventions, where things live, decisions with their reasons, commands verified to work/,
    );
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /At most one or two, only ones recall did not return/,
    );
    expect(BRAIN_INSTRUCTIONS).not.toMatch(/When the task ends, remember/);
    expect(BRAIN_INSTRUCTIONS).not.toMatch(/commands that work/);
  });

  it("never saves the session's own change, a task status, or a contradiction", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /Never save this session's own change or a task status\*\* \("fixed", "added"\); code and git record those/,
    );
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /Never save what contradicts a recalled fact, except an intentional correction that passes its id as `replaces`/,
    );
  });

  it("stays under 300 tokens, since it is resent with every model call", () => {
    // Measured 2026-12-12: 1,282 characters, 296 o200k / 294 cl100k tokens
    // (about 4.3 characters per token). 1,300 characters keeps it under 300.
    expect(BRAIN_INSTRUCTIONS.length).toBeLessThanOrEqual(1300);
  });
});
