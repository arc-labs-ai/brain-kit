import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeOwnerOnly } from "../fs/atomic.js";
import { editCodexToml } from "./codex-toml.js";
import type { Outcome } from "./install.js";
import { run } from "./run.js";
import type { ServerSpec } from "./targets.js";

export function codexHome(home = homedir()): string {
  return process.env.CODEX_HOME || join(home, ".codex");
}

export function codexConfigPath(home = homedir()): string {
  return join(codexHome(home), "config.toml");
}

type CodexProbe =
  | { kind: "http" }
  | { kind: "stdio" }
  | { kind: "failed"; detail: string };

export function probeCodex(bin: string): CodexProbe {
  const result = run(bin, ["--version"], { timeoutMs: 15_000 });
  if (result.missing) {
    return {
      kind: "failed",
      detail: `\`${bin}\` is not on PATH. Install it, or skip this client with --client.`,
    };
  }
  if (
    result.timedOut ||
    result.code === undefined ||
    result.code === 126 ||
    result.code === 127
  ) {
    return { kind: "failed", detail: "could not run the Codex version probe" };
  }
  if (result.code === 0) {
    for (const line of result.stdout.split("\n")) {
      const version = /^codex-cli (\d+)\.(\d+)\.(\d+)$/.exec(line.trim());
      if (version && (Number(version[1]) > 0 || Number(version[2]) >= 47)) {
        return { kind: "http" };
      }
    }
  }
  return { kind: "stdio" };
}

function readConfig(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

export function writeCodexConfig(spec: ServerSpec): Pick<Outcome, "status" | "detail"> {
  const path = codexConfigPath();
  try {
    const source = readConfig(path);
    let updated: string;
    try {
      updated = editCodexToml(source, spec);
    } catch {
      return {
        status: "failed",
        detail: `${path}: invalid TOML or incompatible Brain MCP entry`,
      };
    }
    writeOwnerOnly(path, updated);
    const transport = spec.transport === "http" ? "remote over HTTP" : "local stdio";
    return { status: "configured", detail: `configured ${path} — ${transport}` };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const reason = code && /^E[A-Z0-9]+$/.test(code) ? code : "config I/O failed";
    return { status: "failed", detail: `${path}: ${reason}` };
  }
}
