/**
 * The shared read-merge-write JSON config writer.
 *
 * Most clients keep their MCP servers in a JSON file, and each one of those
 * files belongs to the user, not to us: it holds their other servers, their
 * editor preferences, whatever that app decided to put there. So every write
 * is a merge, and the rules below exist because each has a way to lose
 * someone's configuration.
 *
 * **These files are JSONC, and a write preserves everything it did not mean to
 * change.** Comments, trailing commas, key order, indentation, line endings and
 * every unrelated setting come out of a merge exactly as they went in: the
 * server is applied as a text edit to the one property that holds it, not by
 * reserialising the document. Zed ships `settings.json` with a comment header,
 * and an editor's whole configuration lives in that one file — destroying it is
 * a worse outcome than not configuring the client at all.
 *
 * Neither the map key nor the entry spelling is fixed. The client's writer
 * carries both — see {@link ConfigFile} and the `entry` builders in
 * `targets.ts` — because a map written under the wrong key, or an entry whose
 * endpoint is under the wrong field, parses, loads and serves nothing.
 */

import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  type FormattingOptions,
  type JSONPath,
  type ParseError,
  applyEdits,
  format,
  modify,
  parse,
  printParseErrorCode,
} from "jsonc-parser";

/**
 * A **remote** MCP server entry, as one of these files spells it.
 *
 * The endpoint field is the one that differs. Cursor, Windsurf, Warp, Zed, VS
 * Code, Copilot CLI and Cline read it from `url`; Gemini CLI reads streamable
 * HTTP from `httpUrl` and treats `url` as an SSE endpoint, so a `url` there
 * configures the wrong protocol. Exactly one of the two is written.
 *
 * `type` names the same transport in two spellings: VS Code and Copilot CLI
 * call streamable HTTP `http`, Cline calls it `streamableHttp`. Zed, Cursor,
 * Windsurf and Warp name no transport at all.
 *
 * `tools` is carried only by Copilot CLI, which enables a server's tools by
 * name.
 *
 * Note which key is NOT here: `serverUrl`. Older Windsurf material used it and
 * the current format does not.
 */
export type RemoteEntry = {
  type?: "http" | "streamableHttp";
  url?: string;
  httpUrl?: string;
  headers: Record<string, string>;
  tools?: string[];
};

/**
 * A **local** MCP server entry, run as a child process.
 *
 * `command`, `args` and `env` are spelled the same way by every format. The
 * transport name is not: VS Code calls it `stdio`, Copilot CLI calls it
 * `local`, and the rest name no transport at all.
 */
export type LocalEntry = {
  type?: "stdio" | "local";
  command: string;
  args: string[];
  env: Record<string, string>;
  tools?: string[];
};

export type ServerEntry = RemoteEntry | LocalEntry;

/** Whether this entry describes a remote server, in any format's spelling. */
export function isRemote(entry: ServerEntry): entry is RemoteEntry {
  return "url" in entry || "httpUrl" in entry;
}

/** The endpoint a remote entry points at, whichever field holds it. */
export function endpointOf(entry: RemoteEntry): string | undefined {
  return entry.url ?? entry.httpUrl;
}

/** The bearer a remote entry carries, with its scheme stripped. */
export function bearerOf(entry: RemoteEntry): string {
  return (entry.headers?.Authorization ?? "").replace(/^Bearer\s+/i, "").trim();
}

/**
 * A JSON config file, and the key its server map lives under.
 *
 * The key is per-client and never assumed: VS Code reads `servers`, everything
 * else here reads `mcpServers`, and a map written under the key a client does
 * not read leaves a valid config that serves nothing.
 */
export type ConfigFile = { path: string; key: string };

/** What a write did. */
export type WriteResult = {
  /** Where it was written. */
  path: string;
  /** Whether an existing entry of the same name was replaced. */
  replaced: boolean;
  /** The backup, when one was taken. */
  backup: string | undefined;
};

export class WriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WriteError";
  }
}

/**
 * Merge `entry` into the server map of `file`, under that file's own key.
 *
 * - **An unparseable file is refused, not replaced.** A comment or a trailing
 *   comma is read, not an error; a genuine syntax error is. Either way a file
 *   this cannot read is a file it does not write, and the message names the
 *   line.
 * - **A backup is taken before the first change**, so there is always a way
 *   back from a merge that went wrong.
 * - **The write is atomic** — temp file then rename — so an interrupted write
 *   cannot leave a half-serialised config that the client then refuses to
 *   load.
 * - **The file ends up `0600`.** It now contains an API key. The clients
 *   themselves are inconsistent about this, and a credential in a
 *   world-readable file in a home directory is worth one `chmod`.
 */
export function mergeServer(
  file: ConfigFile,
  name: string,
  entry: ServerEntry,
): WriteResult {
  const { path, key } = file;
  const text = readText(path);
  const existing = parseConfig(path, text);
  const servers = asRecord(existing[key]);
  const replaced = servers !== undefined && Object.hasOwn(servers, name);

  const backup = existsSync(path) ? backupOnce(path) : undefined;

  // What sits under `key` can be something other than a map — a client wrote
  // the wrong type there, or the user did. It holds no server either way, so
  // the map carrying ours replaces it whole.
  const next =
    servers === undefined && Object.hasOwn(existing, key)
      ? edit(text, [key], { [name]: entry })
      : edit(text, [key, name], entry);
  writeAtomic(path, next);
  return { path, replaced, backup };
}

/** Remove `name` from the file's server map, if it is there. */
export function removeServer(file: ConfigFile, name: string): boolean {
  const { path, key } = file;
  if (!existsSync(path)) return false;
  const text = readText(path);
  const existing = parseConfig(path, text);
  const servers = asRecord(existing[key]);
  if (!servers || !Object.hasOwn(servers, name)) return false;
  backupOnce(path);
  writeAtomic(path, edit(text, [key, name], undefined));
  return true;
}

/** The server entry named `name`, if the file has one. */
export function readServer(file: ConfigFile, name: string): ServerEntry | undefined {
  if (!existsSync(file.path)) return undefined;
  let servers: Record<string, unknown> | undefined;
  try {
    const text = readText(file.path);
    servers = asRecord(parseConfig(file.path, text)[file.key]);
  } catch {
    // A config we cannot parse is a config we cannot report on. Not an error
    // here: the caller is inspecting, not writing.
    return undefined;
  }
  const entry = servers?.[name];
  return isServerEntry(entry) ? entry : undefined;
}

/**
 * The file's bytes, or an empty object for a file that is absent or blank.
 *
 * An app can create its config and never write to it, and a blank file is that
 * state rather than corruption. Every later step edits this text, so the
 * document a merge preserves is the user's own bytes.
 */
function readText(path: string): string {
  if (!existsSync(path)) return "{}\n";
  const raw = readFileSync(path, "utf8");
  return raw.trim() === "" ? "{}\n" : raw;
}

/**
 * The config `text` describes, or a refusal.
 *
 * Reads JSONC: comments and trailing commas are valid input. Anything else the
 * scanner objects to, and anything whose top level is not an object, leaves the
 * file untouched — there is no server map to merge into and no way to tell
 * which of the user's bytes a rewrite would cost them.
 */
function parseConfig(path: string, text: string): Record<string, unknown> {
  const errors: ParseError[] = [];
  const parsed: unknown = parse(text, errors, { allowTrailingComma: true });
  const first = errors[0];
  if (first) {
    throw new WriteError(
      `${path} could not be parsed — ${printParseErrorCode(first.error)} on line ${lineAt(
        text,
        first.offset,
      )}. It was left untouched rather than overwritten; comments and trailing commas are fine, so fix that line or add the server by hand.`,
    );
  }
  const record = asRecord(parsed);
  if (!record) {
    throw new WriteError(
      `${path} does not contain a JSON object. Leaving it alone — add the server by hand.`,
    );
  }
  return record;
}

/** The 1-based line `offset` falls on, for a message someone can act on. */
function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === "\n") line++;
  }
  return line;
}

/**
 * Set `path` to `value` in `text`, or remove it when `value` is `undefined`.
 *
 * The result is `text` with **one** region replaced. Comments, trailing
 * commas, key order and every byte outside that region come through unchanged,
 * including a neighbouring entry written on a single line. Only the inserted
 * lines are laid out, and they take the document's own indentation and line
 * endings.
 */
function edit(text: string, path: JSONPath, value: unknown): string {
  const change = modify(text, path, value, {})[0];
  if (!change) return text;
  if (value === undefined) {
    const cut = text.slice(change.offset, change.offset + change.length);
    return applyEdits(text, [{ ...change, content: seamOf(cut) }]);
  }
  const applied = applyEdits(text, [change]);
  const range = laidOut(applied, change.offset, change.content.length);
  return applyEdits(applied, format(applied, range, formatOf(text)));
}

/**
 * The whitespace a removal has to put back.
 *
 * Removing the first entry of a map takes the whitespace on both sides of it,
 * which would leave the next entry on the map's opening line. Restoring the
 * leading run gives that entry back the line and indentation it had. A removal
 * that reaches only one side needs nothing: the separator it left is the one
 * the user wrote.
 */
function seamOf(cut: string): string {
  const leading = /^\s+/.exec(cut)?.[0];
  return leading && /\s$/.test(cut) ? leading : "";
}

/**
 * The region to lay out after an insertion: the inserted text, and the braces
 * of the map it went into when that map was empty.
 *
 * An empty map holds no formatting to preserve, and without its braces in the
 * region the entry has nowhere to start a line.
 */
function laidOut(
  text: string,
  offset: number,
  length: number,
): { offset: number; length: number } {
  const opening = skipSpace(text, offset - 1, -1);
  if (text[opening] !== "{") return { offset, length };
  const closing = skipSpace(text, offset + length, 1);
  const end = text[closing] === "}" ? closing + 1 : offset + length;
  return { offset: opening, length: end - opening };
}

/** The first index from `from`, stepping by `step`, that is not whitespace. */
function skipSpace(text: string, from: number, step: number): number {
  let at = from;
  while (at >= 0 && at < text.length && /\s/.test(text[at] ?? "")) at += step;
  return at;
}

/**
 * The indentation and line ending this document already uses.
 *
 * Taken from the first indented property rather than assumed, so an inserted
 * server does not arrive space-indented in a tab-indented file — a difference
 * the user's formatter would turn into a diff across the whole file.
 */
function formatOf(text: string): FormattingOptions {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const indent = /\n([ \t]+)"/.exec(text)?.[1];
  return indent?.startsWith("\t")
    ? { tabSize: 1, insertSpaces: false, eol }
    : { tabSize: indent?.length ?? 2, insertSpaces: true, eol };
}

/**
 * Copy `path` aside once, keeping the first backup.
 *
 * The FIRST, not the latest: the useful backup is the one from before this
 * tool ever touched the file. Overwriting it on a second run would replace
 * the user's original with our own earlier output — which is exactly when
 * someone reaches for a backup.
 */
function backupOnce(path: string): string {
  const backup = backupPath(path);
  if (!existsSync(backup)) copyFileSync(path, backup);
  return backup;
}

/**
 * Where the backup of `path` goes.
 *
 * Exported because `disconnect` has to look for the same file this writes, and
 * a cleanup command searching for a suffix that the writer no longer uses
 * reports a clean machine while the copies sit there.
 */
export function backupPath(path: string): string {
  return `${path}.brain-backup`;
}

/** Write via a temp file and rename, then lock the permissions down. */
function writeAtomic(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), `.${basename(path)}.brain-tmp`);
  writeFileSync(temp, contents, { encoding: "utf8", mode: 0o600 });
  renameSync(temp, path);
  try {
    chmodSync(path, 0o600);
  } catch {
    // A filesystem that does not do POSIX modes. The content is still right.
  }
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function isServerEntry(value: unknown): value is ServerEntry {
  const record = asRecord(value);
  if (!record) return false;
  // Every shape counts as configured, in every format's spelling. Recognising
  // only the local one is how `doctor` came to report a perfectly good remote
  // server as missing.
  if (typeof record.url === "string" || typeof record.httpUrl === "string") return true;
  return typeof record.command === "string" && Array.isArray(record.args);
}
