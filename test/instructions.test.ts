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

  it("keeps safety guidance in managed instructions", () => {
    expect(BRAIN_INSTRUCTIONS).toContain(
      "A claim about code is a lead. Verify it in source.",
    );
    expect(BRAIN_INSTRUCTIONS).toContain(
      "tell the user and offer to correct or `forget` it",
    );
    expect(BRAIN_INSTRUCTIONS).toContain(
      "Attribute a reason to the user only if the note says they gave it.",
    );
    expect(BRAIN_INSTRUCTIONS).toContain(
      "Prefer the user's word over agent notes, even if older. Ask if unclear.",
    );
    expect(BRAIN_INSTRUCTIONS).toContain(
      "Report failed or refused Brain calls to the user, including unavailable recall and unconfirmed writes.",
    );
  });

  it("corrects by forgetting, and writes a replacement only when none exists", () => {
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /For a memory the user says is wrong, `forget` it and its `collapsed` ids/,
    );
    expect(BRAIN_INSTRUCTIONS).toMatch(
      /If none states the right fact, `remember` it with `"replaces": \[ids\]`/,
    );
    expect(BRAIN_INSTRUCTIONS).not.toMatch(/wrong id as `replaces`/);
    expect(BRAIN_INSTRUCTIONS).toMatch(/Never write that earlier memories were wrong/);
  });
});
