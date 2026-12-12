/**
 * The standing instruction that makes an agent use Brain without being asked.
 *
 * A client with no hooks recalls and remembers only when the model decides to,
 * and a skill loads only when its description matches the task. A client that
 * reads a user-level instructions file on every session gets one short block
 * there instead: recall before answering from earlier work, remember what a
 * later session needs. It costs about 300 tokens per session, not per turn, and carries everything a plain recall or remember needs, so no skill file is read for one.
 *
 * The block sits between markers and is the only part of the file this module
 * writes or removes; the rest of the file is the user's.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { codexHome } from "./codex-config.js";

const START =
  "<!-- brain:start — written by @brain-db/cli; `npx @brain-db/cli disconnect` removes it -->";
const END = "<!-- brain:end -->";

export const BRAIN_INSTRUCTIONS = `${START}
## Brain memory

The \`brain\` MCP server is this user's memory across sessions. Use it without being asked; a plain recall or remember needs no skill file.

- **Recall** before answering anything that depends on this user, this project or earlier work: call \`recall\` with \`{"query": "<short topic>"}\` (its only required argument). An empty result means nothing is stored; say so rather than guess. Skip it for self-contained questions.
- **Remember** a preference, a decision and its reason, a convention, or a fact a later session needs: call \`remember\` with \`{"content": "<one self-contained sentence>"}\` (its only required argument). If it replaces an earlier fact, say what it replaces. Never store secrets or code.
- The connection already picks the space; do not pass or change one. If the \`brain\` tools are missing or fail, say memory is unavailable and never claim a write or recall that did not happen.
- Load a \`brain-*\` skill only for unusual work: correcting or forgetting a stored fact (brain-memory), statements and provenance (brain-knowledge), people and systems as linked objects (brain-entities), types (brain-schema), spaces, sessions and provider keys (brain-workspace).
${END}`;

/**
 * The user-level instructions file each client reads on every session, by
 * client id. Codex reads `AGENTS.override.md` in place of `AGENTS.md` when it
 * exists, so the block goes where Codex will read it.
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

/** `text` with the Brain block removed, and whether there was one. */
function withoutBlock(text: string): { rest: string; found: boolean } {
  const start = text.indexOf(START);
  const end = text.indexOf(END, start);
  if (start < 0 || end < 0) return { rest: text, found: false };
  const before = text.slice(0, start).replace(/\n+$/, "");
  const after = text.slice(end + END.length).replace(/^\n+/, "");
  const rest = before && after ? `${before}\n\n${after}` : before || after;
  return { rest, found: true };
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
    const current = read(path);
    const { rest, found } = withoutBlock(current ?? "");
    const body = rest.replace(/\n+$/, "");
    const next = `${body ? `${body}\n\n` : ""}${BRAIN_INSTRUCTIONS}\n`;
    if (current === next) {
      return {
        path,
        status: "skipped",
        detail: `${path} already carries the Brain block`,
      };
    }
    const verb = found ? "update" : "add";
    if (dryRun)
      return {
        path,
        status: "skipped",
        detail: `would ${verb} the Brain block in ${path}`,
      };
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, next);
    return {
      path,
      status: found ? "updated" : "installed",
      detail: `${found ? "updated" : "added"} the Brain block in ${path}`,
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
    const { rest, found } = withoutBlock(current);
    if (!found) return undefined;
    if (dryRun)
      return {
        path,
        status: "skipped",
        detail: `would remove the Brain block from ${path}`,
      };
    if (rest.trim() === "") rmSync(path, { force: true });
    else writeFileSync(path, rest.endsWith("\n") ? rest : `${rest}\n`);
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
