import { type AST, parseTOML } from "toml-eslint-parser";
import { BRAIN_TOOLS, type BrainTool } from "./brain-tools.js";
import type { ServerSpec } from "./targets.js";

export const DEFAULT_BRAIN_SUBJECT = "user";
export const BRAIN_SUBJECT_HEADER = "X-Brain-Subject";

type Path = (string | number)[];
type Table = AST.TOMLTable;
type Assignment = AST.TOMLKeyValue;
type Range = Assignment["range"];
type Edit = { range: Range; text: string };

const managedEnv = ["BRAIN_MCP_BACKEND_URL", "BRAIN_MCP_API_KEY", "BRAIN_SPACE"];
const transportMaps = ["http_headers", "env", "env_http_headers"];

function incompatible(): Error {
  return new Error("invalid TOML or incompatible Brain MCP entry");
}

function startsWith(path: Path, prefix: Path): boolean {
  return prefix.every((segment, index) => path[index] === segment);
}

function keyPath(key: AST.TOMLKey): string[] {
  return key.keys.map((part) => (part.type === "TOMLBare" ? part.name : part.value));
}

function basicString(value: string): string {
  return JSON.stringify(value).replaceAll("\u007f", "\\u007f");
}

function keySegment(value: string): string {
  return /^[a-zA-Z0-9_-]+$/.test(value) ? value : basicString(value);
}

function stringArray(values: string[]): string {
  return `[${values.map(basicString).join(", ")}]`;
}

class DocumentEdits {
  private readonly edits: Edit[] = [];
  private readonly insertions = new Map<number, string[]>();
  private readonly newline: string;

  constructor(
    private readonly source: string,
    private readonly comments: AST.TOMLProgram["comments"],
  ) {
    const firstNewline = source.indexOf("\n");
    this.newline = firstNewline > 0 && source[firstNewline - 1] === "\r" ? "\r\n" : "\n";
  }

  remove(range: Range): void {
    this.replace(range, "");
  }

  replace(range: Range, value: string): void {
    const [start, end] = range;
    const firstComment = this.comments.findIndex((comment) => comment.range[0] >= start);
    let preserved = "";
    let offset = start;
    for (const comment of firstComment === -1 ? [] : this.comments.slice(firstComment)) {
      const [commentStart, commentEnd] = comment.range;
      if (commentStart >= end) break;
      preserved += this.lineBreaks(offset, commentStart);
      preserved += this.source.slice(commentStart, commentEnd);
      offset = commentEnd;
    }
    preserved += this.lineBreaks(offset, end);
    this.edits.push({ range, text: value + preserved });
  }

  removeTable(table?: Table): void {
    if (!table) return;
    const closingBracket = this.source.indexOf("]", table.key.range[1]);
    this.remove([table.range[0], closingBracket + 1]);
    for (const assignment of table.body) this.remove(assignment.range);
  }

  private lineBreaks(start: number, end: number): string {
    return this.source.slice(start, end).replace(/[^\r\n]/g, "");
  }

  insert(table: Table | undefined, path: string[], lines: string[]): void {
    if (lines.length === 0) return;
    const newlineAt = table ? this.source.indexOf("\n", table.key.range[1]) : -1;
    const offset = newlineAt === -1 ? this.source.length : newlineAt + 1;
    const pending = this.insertions.get(offset) ?? [];
    if (table) pending.unshift(...lines);
    else pending.push(`[${path.map(keySegment).join(".")}]`, ...lines);
    this.insertions.set(offset, pending);
  }

  apply(): string {
    for (const [offset, lines] of this.insertions) {
      const prefix = offset > 0 && this.source[offset - 1] !== "\n" ? this.newline : "";
      const suffix =
        offset < this.source.length || this.source.endsWith("\n") || offset === 0
          ? this.newline
          : "";
      this.edits.push({
        range: [offset, offset],
        text: prefix + lines.join(this.newline) + suffix,
      });
    }

    let result = this.source;
    this.edits.sort((a, b) => b.range[0] - a.range[0] || b.range[1] - a.range[1]);
    for (const {
      range: [start, end],
      text,
    } of this.edits) {
      result = result.slice(0, start) + text + result.slice(end);
    }
    return result;
  }
}

type IndexedAssignment = { node: Assignment; path: Path; owner: Path };

function indexDocument(document: AST.TOMLProgram) {
  const tables: Table[] = [];
  const assignments: IndexedAssignment[] = [];
  for (const node of document.body[0].body) {
    if (node.type === "TOMLTable") {
      tables.push(node);
      for (const assignment of node.body) {
        assignments.push({
          node: assignment,
          path: [...node.resolvedKey, ...keyPath(assignment.key)],
          owner: node.resolvedKey,
        });
      }
    } else {
      assignments.push({ node, path: keyPath(node.key), owner: [] });
    }
  }
  return { tables, assignments };
}

function explicitTable(
  index: ReturnType<typeof indexDocument>,
  path: string[],
  allowDottedChildren = false,
): Table | undefined {
  for (const assignment of index.assignments) {
    if (startsWith(path, assignment.path)) throw incompatible();
    if (
      !allowDottedChildren &&
      assignment.path.length > path.length &&
      startsWith(assignment.path, path) &&
      !startsWith(assignment.owner, path)
    ) {
      throw incompatible();
    }
  }
  const table = index.tables.find(
    (candidate) =>
      candidate.resolvedKey.length === path.length &&
      startsWith(candidate.resolvedKey, path),
  );
  if (
    index.tables.some(
      (candidate) =>
        startsWith(candidate.resolvedKey, path) &&
        typeof candidate.resolvedKey[path.length] === "number",
    )
  ) {
    throw incompatible();
  }
  return table;
}

class TableEdits {
  private readonly pending: string[] = [];
  private readonly entries = new Map<string, Assignment>();

  constructor(
    private readonly edits: DocumentEdits,
    private readonly table: Table | undefined,
    private readonly path: string[],
  ) {
    for (const node of table?.body ?? []) {
      const [key, ...rest] = keyPath(node.key);
      if (key !== undefined && rest.length === 0) this.entries.set(key, node);
    }
  }

  set(key: string, value: string): void {
    const entry = this.entries.get(key);
    if (entry) this.edits.replace(entry.value.range, value);
    else this.pending.push(`${keySegment(key)} = ${value}`);
  }

  remove(key: string): void {
    const entry = this.entries.get(key);
    if (entry) this.edits.remove(entry.range);
  }

  removeFields(keys: string[]): void {
    for (const key of keys) this.remove(key);
  }

  header(key: string, value?: string): void {
    const lower = key.toLowerCase();
    for (const existing of this.entries.keys()) {
      if (existing.toLowerCase() === lower && (existing !== key || value === undefined)) {
        this.remove(existing);
      }
    }
    if (value !== undefined) this.set(key, basicString(value));
  }

  stripInheritedEnv(): void {
    const entry = this.entries.get("env_vars");
    if (!entry) return;
    if (entry.value.type !== "TOMLArray") throw incompatible();
    const names = entry.value.elements.map((node) => {
      if (node.type !== "TOMLValue" || node.kind !== "string") throw incompatible();
      return node.value;
    });
    const remaining = names.filter((name) => !managedEnv.includes(name));
    if (remaining.length !== names.length) this.set("env_vars", stringArray(remaining));
  }

  flush(): void {
    this.edits.insert(this.table, this.path, this.pending);
  }
}

function editDocument(source: string, spec: ServerSpec): string {
  const document = parseTOML(source);
  const index = indexDocument(document);
  const parent = ["mcp_servers"];
  const path = [...parent, spec.name];
  explicitTable(index, parent, true);
  const brainTable = explicitTable(index, path);
  const mapTables = new Map(
    transportMaps.map((map) => {
      const mapPath = [...path, map];
      const table = explicitTable(index, mapPath);
      if (
        index.tables.some(
          (candidate) =>
            candidate.resolvedKey.length > mapPath.length &&
            startsWith(candidate.resolvedKey, mapPath),
        ) ||
        table?.body.some((assignment) => assignment.key.keys.length > 1)
      ) {
        throw incompatible();
      }
      return [map, table];
    }),
  );
  const edits = new DocumentEdits(source, document.comments);
  const brain = new TableEdits(edits, brainTable, path);
  brain.removeFields(["bearer_token_env_var", "bearer_token"]);

  if (spec.transport === "http") {
    brain.set("url", basicString(spec.url));
    brain.removeFields(["command", "args", "env_vars", "cwd"]);
    edits.removeTable(mapTables.get("env"));
    brain.flush();

    const headers = new TableEdits(edits, mapTables.get("http_headers"), [
      ...path,
      "http_headers",
    ]);
    headers.header("Authorization", `Bearer ${spec.apiKey}`);
    headers.header("X-Brain-Space", spec.space);
    headers.header(BRAIN_SUBJECT_HEADER, DEFAULT_BRAIN_SUBJECT);
    headers.flush();
    const inherited = new TableEdits(edits, mapTables.get("env_http_headers"), [
      ...path,
      "env_http_headers",
    ]);
    inherited.header("Authorization");
    inherited.header("X-Brain-Space");
    inherited.header(BRAIN_SUBJECT_HEADER);
  } else {
    brain.set("command", basicString(spec.command));
    brain.set("args", stringArray(spec.args));
    brain.remove("url");
    brain.stripInheritedEnv();
    edits.removeTable(mapTables.get("http_headers"));
    edits.removeTable(mapTables.get("env_http_headers"));
    brain.flush();

    const env = new TableEdits(edits, mapTables.get("env"), [...path, "env"]);
    for (const key of managedEnv) {
      const value = spec.env[key];
      if (value === undefined) env.remove(key);
      else env.set(key, basicString(value));
    }
    env.flush();
  }
  const toolsPath = [...path, "tools"];
  explicitTable(index, toolsPath, true);
  for (const tool of BRAIN_TOOLS) {
    const mode = approvalMode(tool);
    if (mode === undefined) continue;
    const toolPath = [...toolsPath, tool.name];
    const table = new TableEdits(edits, explicitTable(index, toolPath), toolPath);
    table.set("approval_mode", basicString(mode));
    table.flush();
  }
  const result = edits.apply();
  parseTOML(result);
  return result;
}

/**
 * Destructive tools whose blast radius is one record the user can name: one
 * memory, one claim or one edge. A user who says a memory is wrong
 * has asked for exactly this change, and `remember` with `replaces` already
 * forgets the memories it lists unprompted, so these run without asking.
 *
 * Every other destructive tool (deleting, overwriting or merging entities, which
 * carry every claim and edge about them; dropping or replacing schema; deleting
 * a session, the space or the provider key) acts on a whole scope or cannot be
 * undone, and always asks. A destructive tool
 * not named here asks too.
 */
export const SINGLE_RECORD_TOOLS: ReadonlySet<string> = new Set([
  "forget",
  "delete_statement",
  "retract_statement",
  "delete_relation",
  "unlink",
]);

/**
 * Codex's approval for one Brain tool, or undefined to keep Codex's default.
 *
 * Codex's default (`auto`) runs a tool annotated `readOnlyHint` without asking,
 * and asks for any other tool unless it is annotated neither destructive nor
 * open-world. Brain's write tools carry no `openWorldHint`, so without an
 * override every write asks, and `codex exec`, which cannot ask, cancels it.
 * A non-destructive write and a single-record delete are approved; any other
 * destructive tool always asks.
 */
function approvalMode(tool: BrainTool): "approve" | "prompt" | undefined {
  if (tool.readOnly) return undefined;
  if (!tool.destructive) return "approve";
  return SINGLE_RECORD_TOOLS.has(tool.name) ? "approve" : "prompt";
}

/**
 * Edits only the Brain entry at `mcp_servers.<name>`, which must be absent or
 * an explicit table. Its `http_headers`, `env` and `env_http_headers` maps
 * must be absent or explicit subtables. The `mcp_servers` parent supports
 * standard tables, including implicit parents of sibling entries.
 * Other forms at these paths, or invalid TOML before or after editing, throw
 * `invalid TOML or incompatible Brain MCP entry` without source text.
 * Text outside the edited ranges is returned unchanged.
 */
export function editCodexToml(source: string, spec: ServerSpec): string {
  try {
    return editDocument(source, spec);
  } catch {
    throw incompatible();
  }
}
