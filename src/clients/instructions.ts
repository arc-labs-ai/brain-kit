/**
 * The standing instruction that makes an agent use Brain without being asked.
 *
 * A client with no hooks recalls and remembers only when the model decides to,
 * and a skill loads only when its description matches the task. A client that
 * reads a user-level instructions file on every session gets one short block
 * there instead. The block is resent with every model call of a session, so it
 * stays near 350 tokens and carries everything a plain recall or remember
 * needs; no skill file is read for one.
 *
 * What it asks for: two small recalls when a task starts, one on the task's
 * topic and one on the project's conventions and commands, so a rule every task
 * must follow reaches a task whatever its topic. Recalled conventions and
 * decisions are used in place of re-reading code, but a recalled claim about
 * the code is a lead, checked in the code before it is acted on; when the code
 * contradicts it, the user is told and offered a correction or a forget. A
 * memory's reason is never passed off as the user's words unless the memory
 * says the user said it. When memories disagree, what the user said wins over
 * what an agent recorded, however much newer. Any Brain call that fails or is
 * refused is told to the user. It saves at most one or two facts that stay true for the next fresh
 * session (conventions, where things live, decisions with their reasons) and
 * only ones recall did not return; never the session's own change, a task
 * status or a run's result, which the code and git record. A memory the user
 * says is wrong is forgotten by id together with the near-duplicate ids recall
 * lists under `collapsed`; only when no stored memory already states the right
 * fact is a replacement remembered instead, with all those ids as the
 * `replaces` list, and never as text about earlier memories being wrong.
 *
 * The block sits between markers and is the only part of the file this module
 * writes or removes; the rest of the file is the user's.
 */

import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeOwnerOnly } from "../fs/atomic.js";
import { codexHome } from "./codex-config.js";

const START =
  "<!-- brain:start — written by @brain-db/cli; `npx @brain-db/cli disconnect` removes it -->";
const END = "<!-- brain:end -->";

export const BRAIN_INSTRUCTIONS = `${START}
## Brain memory

The \`brain\` MCP server stores memory across sessions. Use it without being asked.

- **When a task starts, \`recall\` twice in one turn:** \`{"query": "<short topic>", "max_results": 5}\`, and the same for "project conventions: package manager, test and build commands". Again only if the task changes direction.
- **Recalled conventions and decisions replace re-reading code. A claim about the code is a lead:** verify it; if the code disagrees, tell the user and offer to fix or \`forget\` it. A memory's reason is not the user's words unless it says so.
- If memories disagree, the user's word beats an agent's record, even if older; ask if unclear. If a Brain call fails or is refused, tell the user; never claim success.
- After work, **save only facts that stay true for the next fresh session** (conventions, where things live, decisions with reasons), one or two recall missed: \`remember\` with \`{"content": "<one standalone sentence>"}\`. Never secrets or code.
- **Never save your own change, a task status or a run's result** ("fixed", "tests passed"); git records those.
- **Wrong memory:** \`forget\` it and its \`collapsed\` ids; if none states the right fact, \`remember\` it with \`"replaces": [ids]\`. Never write that earlier memories were wrong.
- Use the connected space. Load the relevant \`brain-*\` skill for other operations or degraded recall.
${END}`;

/**
 * The user-level instructions file each client reads on every session, by
 * client id. Codex reads `AGENTS.override.md` in place of `AGENTS.md` when it
 * exists, so the block goes where Codex will read it.
 * https://learn.chatgpt.com/docs/agent-configuration/agents-md
 */
export function instructionsFile(clientId: string): string | undefined {
  switch (clientId) {
    case "codex": {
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
