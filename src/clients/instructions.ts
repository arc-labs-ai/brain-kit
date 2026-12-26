/** The managed Brain block in the client’s user-level instructions. */

import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeOwnerOnly } from "../fs/atomic.js";
import { codexHome } from "./codex-config.js";
import { bundledSkillsDir } from "./skills.js";
import { NATIVE_CLIENT_ID } from "./targets.js";

const START =
  "<!-- brain:start — written by @brain-db/cli; `npx @brain-db/cli disconnect` removes it -->";
const END = "<!-- brain:end -->";

const skill = readFileSync(join(bundledSkillsDir(), "brain-memory", "SKILL.md"), "utf8");
const workflow = /^## Before and after work\r?\n([\s\S]+?)^## /m.exec(skill)?.[1];
if (!workflow?.trim()) throw new Error("Brain memory workflow is missing");

export const BRAIN_INSTRUCTIONS = `${START}
## Brain memory

Use the Brain MCP server in the connected space.

${workflow.trim()}

- A claim about code is a lead. Verify it in source. If contradicted, tell the user and offer to correct or \`forget\` it.
- Prefer the user's word over agent notes, even if older. Ask if unclear. Attribute a reason to the user only if the note says they gave it.
- Report failed or refused Brain calls to the user, including unavailable recall and unconfirmed writes.
- For a memory the user says is wrong, \`forget\` it and its \`collapsed\` ids. If none states the right fact, \`remember\` it with \`"replaces": [ids]\` instead. Never write that earlier memories were wrong.
- Load the relevant \`brain-*\` skill for other operations or degraded recall.
${END}`;

/**
 * The user-level instructions file each client reads on every session, by
 * client id. Codex reads `AGENTS.override.md` in place of `AGENTS.md` when it
 * exists, so the block goes where Codex will read it.
 * https://learn.chatgpt.com/docs/agent-configuration/agents-md
 */
export function instructionsFile(clientId: string): string | undefined {
  switch (clientId) {
    case NATIVE_CLIENT_ID.CODEX: {
      const override = join(codexHome(), "AGENTS.override.md");
      return existsSync(override) ? override : join(codexHome(), "AGENTS.md");
    }
    case "gemini-cli":
      return join(homedir(), ".gemini", "GEMINI.md");
    case "copilot-cli":
      return join(
        process.env.COPILOT_HOME ?? join(homedir(), ".copilot"),
        "copilot-instructions.md",
      );
    default:
      return undefined;
  }
}

export type InstructionResult = {
  path: string;
  status: "installed" | "updated" | "removed" | "skipped" | "failed";
  detail: string;
};

function blockRange(text: string): [number, number] | undefined {
  const start = text.indexOf(START);
  if (start < 0) return undefined;
  const end = text.indexOf(END, start + START.length);
  if (end < 0 || text.indexOf(START, start + START.length) >= 0) {
    throw Object.assign(new Error("Invalid Brain instructions block"), {
      code: "EINVAL",
    });
  }
  return [start, end + END.length];
}

function read(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

/** Add or refresh the Brain block in `path`, keeping everything else. */
export function installInstructions(path: string, dryRun: boolean): InstructionResult {
  try {
    const current = read(path) ?? "";
    const block = blockRange(current);
    const separator =
      !current || current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
    const next = block
      ? current.slice(0, block[0]) + BRAIN_INSTRUCTIONS + current.slice(block[1])
      : `${current + separator + BRAIN_INSTRUCTIONS}\n`;
    if (current === next) {
      return {
        path,
        status: "skipped",
        detail: `${path} already carries the Brain block`,
      };
    }
    const verb = block ? "update" : "add";
    if (dryRun)
      return {
        path,
        status: "skipped",
        detail: `would ${verb} the Brain block in ${path}`,
      };
    writeOwnerOnly(path, next);
    return {
      path,
      status: block ? "updated" : "installed",
      detail: `${block ? "updated" : "added"} the Brain block in ${path}`,
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "write failed";
    return { path, status: "failed", detail: `${path}: ${code}` };
  }
}

/** Remove the Brain block from `path`, and the file when nothing else is left. */
export function removeInstructions(
  path: string,
  dryRun: boolean,
): InstructionResult | undefined {
  try {
    const current = read(path);
    if (current === undefined) return undefined;
    const block = blockRange(current);
    if (!block) return undefined;
    if (dryRun)
      return {
        path,
        status: "skipped",
        detail: `would remove the Brain block from ${path}`,
      };
    const before = current.slice(0, block[0]);
    const after = current.slice(block[1]);
    if (/^[\r\n]*$/.test(before + after)) rmSync(path);
    else {
      const suffix = after.replace(/^\r?\n/, "");
      writeOwnerOnly(path, suffix ? before + suffix : before.replace(/\n\n$/, "\n"));
    }
    return { path, status: "removed", detail: `removed the Brain block from ${path}` };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "write failed";
    return { path, status: "failed", detail: `${path}: ${code}` };
  }
}

/** Every instructions file a client could have been given the block in. */
export function allInstructionFiles(): string[] {
  const codexFiles = ["AGENTS.override.md", "AGENTS.md"].map((name) =>
    join(codexHome(), name),
  );
  const others = ["gemini-cli", "copilot-cli"].flatMap(
    (id) => instructionsFile(id) ?? [],
  );
  return [...codexFiles, ...others];
}
