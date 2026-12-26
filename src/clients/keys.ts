import { readFileSync } from "node:fs";
import { getStaticTOMLValue, parseTOML } from "toml-eslint-parser";
import { codexConfigPath } from "./codex-config.js";
import { KEY_PREFIX, SERVER_NAME, claudePluginSnapshot, ownsEntry } from "./install.js";
import { bearerOf, isRemote, readServer } from "./json.js";
import type { ClientTarget } from "./targets.js";

/**
 * Where a client keeps the Brain key `connect` gave it.
 *
 * - `none`: the client holds no Brain key.
 * - `found`: the key, and the Brain that issued it when the config names one.
 * - `unreadable`: the client holds a Brain key that cannot be read from here;
 *   `reason` says where it is, in a phrase that follows the client's name.
 */
export type KeyLocation =
  | { kind: "none" }
  | { kind: "found"; key: string; backendUrl: string | undefined }
  | { kind: "unreadable"; reason: string };

const NONE: KeyLocation = { kind: "none" };

/**
 * The Brain key `target` holds, read from every place `connect` writes one:
 * a JSON client's bearer header or `BRAIN_MCP_API_KEY` env entry; Codex's
 * `http_headers.Authorization`, `bearer_token`, `env.BRAIN_MCP_API_KEY`, or an
 * environment variable its entry names; and the Claude Code plugin, through Claude Code’s native hook context.
 */
export function installedKey(target: ClientTarget): KeyLocation {
  const writer = target.writer;
  switch (writer.kind) {
    case "json":
      return jsonKey(writer);
    case "codex-toml":
      return codexKey(codexConfigPath());
    case "plugin": {
      const snapshot = claudePluginSnapshot(writer.bin);
      if (snapshot.kind === "absent") return NONE;
      if (snapshot.kind === "active") {
        return { kind: "found", key: snapshot.key, backendUrl: snapshot.backendUrl };
      }
      return {
        kind: "unreadable",
        reason:
          snapshot.kind === "unreadable"
            ? snapshot.reason
            : "has incomplete Brain plugin options",
      };
    }
  }
}

function jsonKey(file: Parameters<typeof readServer>[0]): KeyLocation {
  const entry = readServer(file, SERVER_NAME);
  if (!entry) return NONE;
  if (isRemote(entry)) {
    return fromValue(
      bearerOf(entry),
      undefined,
      `the Authorization header in ${file.path}`,
    );
  }
  if (!ownsEntry(entry)) return NONE;
  return fromValue(
    entry.env?.BRAIN_MCP_API_KEY ?? "",
    backendOf(entry.env?.BRAIN_MCP_BACKEND_URL),
    `BRAIN_MCP_API_KEY in ${file.path}`,
  );
}

/** The key in Codex's `[mcp_servers.brain]` entry at `path`. */
export function codexKey(path: string): KeyLocation {
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return NONE;
    return {
      kind: "unreadable",
      reason: `has a config at ${path} that could not be read`,
    };
  }
  let document: unknown;
  try {
    document = getStaticTOMLValue(parseTOML(source));
  } catch {
    return {
      kind: "unreadable",
      reason: `has a config at ${path} that is not valid TOML`,
    };
  }
  const brain = record(record(record(document).mcp_servers)[SERVER_NAME]);
  if (Object.keys(brain).length === 0) return NONE;

  const literal =
    header(record(brain.http_headers), "authorization") ?? brain.bearer_token;
  if (typeof literal === "string" && literal.trim() !== "") {
    return fromValue(literal, undefined, `the Authorization header in ${path}`);
  }
  const env = record(brain.env);
  if (typeof env.BRAIN_MCP_API_KEY === "string") {
    return fromValue(
      env.BRAIN_MCP_API_KEY,
      backendOf(
        typeof env.BRAIN_MCP_BACKEND_URL === "string"
          ? env.BRAIN_MCP_BACKEND_URL
          : undefined,
      ),
      `BRAIN_MCP_API_KEY in ${path}`,
    );
  }
  const named =
    header(record(brain.env_http_headers), "authorization") ?? brain.bearer_token_env_var;
  if (typeof named === "string" && named.trim() !== "") {
    return fromVariable(named.trim(), path);
  }
  const inherited = Array.isArray(brain.env_vars) ? brain.env_vars : [];
  if (inherited.includes("BRAIN_MCP_API_KEY")) {
    return fromVariable("BRAIN_MCP_API_KEY", path);
  }
  return NONE;
}

/**
 * A config value holding a key, a `Bearer` header, or a reference to an
 * environment variable (`${env:NAME}`, `${NAME}`, `$NAME`).
 */
function fromValue(
  raw: string,
  backendUrl: string | undefined,
  where: string,
): KeyLocation {
  const value = raw.replace(/^Bearer\s+/i, "").trim();
  const reference =
    /^\$(?:\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))$/.exec(value);
  const name = reference?.[1] ?? reference?.[2];
  if (name !== undefined) {
    // A reference counts only when it plausibly names a Brain key; another
    // server's variable is not this command's business.
    if (!/BRAIN/i.test(name)) return NONE;
    return fromVariable(name, where, backendUrl);
  }
  return value.startsWith(KEY_PREFIX) ? { kind: "found", key: value, backendUrl } : NONE;
}

/** The key in environment variable `name`, which a config at `where` names. */
function fromVariable(name: string, where: string, backendUrl?: string): KeyLocation {
  const value = (process.env[name] ?? "").replace(/^Bearer\s+/i, "").trim();
  if (value.startsWith(KEY_PREFIX)) return { kind: "found", key: value, backendUrl };
  return {
    kind: "unreadable",
    reason: `reads its key from $${name} (named in ${where}), which ${value === "" ? "is not set" : "holds no Brain key"} in this shell`,
  };
}

function backendOf(url: string | undefined): string | undefined {
  const trimmed = url?.trim().replace(/\/+$/, "");
  return trimmed ? trimmed : undefined;
}

function header(headers: Record<string, unknown>, name: string): unknown {
  const match = Object.keys(headers).find((key) => key.toLowerCase() === name);
  return match === undefined ? undefined : headers[match];
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
