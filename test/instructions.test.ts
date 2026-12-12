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

  it("recalls once and small, trusts what it recalls, and saves what a later session needs", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(/Recall once, when a task starts/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/"max_results": 5/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/only when the task changes direction/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/Recalled project facts are true/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/Open only the files you will change/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/say memory was unavailable/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/project-map fact/);
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /one fact per call, nothing recall already returned/,
    );
  });

  it("stays small, since it is resent with every model call", () => {
    // About 300 tokens at four characters per token.
    expect(BRAIN_INSTRUCTIONS.length).toBeLessThanOrEqual(1250);
  });
});
