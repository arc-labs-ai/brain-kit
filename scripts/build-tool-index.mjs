#!/usr/bin/env node
/**
 * Regenerate everything this package says about brain-mcp's tools from the
 * installed `@brain-db/mcp` (the devDependency pinned in package-lock.json).
 *
 *     node scripts/build-tool-index.mjs           write the generated files
 *     node scripts/build-tool-index.mjs --check   exit 1 when any is stale
 *
 * The tools are read from the definitions each group module under
 * `dist/server/tools/` exports, and the stdio-only set from what the package's
 * own `buildServer` registers as a stdio server and as an HTTP server, so the
 * names, annotations, descriptions and the stdio-only set are the ones that
 * version serves.
 *
 * Writes:
 * - `skills/brain-memory/references/tool-index.md`, the one-line index;
 * - `src/clients/brain-tools.ts`, each tool's name and annotations, which the
 *   Codex writer turns into per-tool approval;
 * - every `<!--tools:KEY-->N<!--/tools-->` count in the skills and README.
 *   KEY is `http`, `stdio`, `stdio-only`, or a skill name (its tools on stdio).
 */

import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = join(root, "node_modules", "@brain-db", "mcp");
const toolsDir = join(pkgDir, "dist", "server", "tools");

/** Which skill explains the work each group of tools belongs to. */
const SKILL_FOR = {
  memory: "brain-memory",
  cognitive: "brain-memory",
  entities: "brain-entities",
  graph: "brain-entities",
  knowledge: "brain-knowledge",
  schema: "brain-schema",
  identity: "brain-workspace",
  workspace: "brain-workspace",
  query: "brain-workspace",
};

/** Presentation order: the common loop first, the specialised surface after. */
const ORDER = [
  "memory",
  "cognitive",
  "entities",
  "graph",
  "knowledge",
  "schema",
  "identity",
  "workspace",
  "query",
];

const TITLE = {
  memory: "Store and retrieve",
  cognitive: "Reason over what is held",
  entities: "Entities",
  graph: "Graph edges",
  knowledge: "Statements and relations",
  schema: "Schema",
  identity: "Identity and capability",
  workspace: "Sessions and spaces",
  query: "Query diagnostics",
};

const SAFEGUARDS = new Map([
  ["resolve_entity", "allow_create"],
  ["delete_space", "confirm_space_id"],
]);

/** Files carrying `<!--tools:KEY-->N<!--/tools-->` counts. */
const COUNTED = ["README.md", "skills/brain-memory/references/guide.md"];

const INDEX = "skills/brain-memory/references/tool-index.md";
const TOOLS_TS = "src/clients/brain-tools.ts";

function fail(message) {
  process.stderr.write(`build-tool-index: ${message}\n`);
  process.exit(1);
}

/** The tools each group owns and their client approval annotations. */
async function defined(domain) {
  const module = await import(pathToFileURL(join(toolsDir, `${domain}.js`)).href);
  const tools = Object.values(module)
    .filter(Array.isArray)
    .flat()
    .filter(
      (tool) => typeof tool?.name === "string" && typeof tool?.description === "string",
    )
    .map((tool) => ({
      name: tool.name,
      annotations: tool.annotations ?? {},
    }));
  if (tools.length === 0) fail(`${domain}.js exports no tool definitions`);
  return tools;
}

/** The tools the package's server registers on stdio or over HTTP. */
async function served(readsLocalEnvironment) {
  const { buildServer } = await import(
    pathToFileURL(join(pkgDir, "dist", "server", "index.js")).href
  );
  // Registering tools does no backend I/O. Naming the client only stores a
  // getter for the X-Brain-Client header; any other access fails the check.
  const backend = new Proxy(
    { nameClient() {} },
    {
      get(target, property) {
        if (property === "nameClient") return target.nameClient;
        fail("buildServer called the backend while registering");
      },
    },
  );
  // McpServer keeps what it registered in `_registeredTools`; the SDK has no
  // public read of it.
  const registeredTools = buildServer(backend, {
    readsLocalEnvironment,
  })._registeredTools;
  if (typeof registeredTools !== "object" || registeredTools === null) {
    fail("buildServer returned a server without _registeredTools");
  }
  return new Map(Object.entries(registeredTools));
}

function normalize(text) {
  return text.replace(/\s+/g, " ").trim();
}

function indexLine(name) {
  const tool = stdio.get(name);
  const text = normalize(tool.description);
  const parameter = SAFEGUARDS.get(name);
  if (parameter === undefined) return text;

  const description = tool.inputSchema?.shape?.[parameter]?.description;
  if (typeof description !== "string" || !normalize(description)) {
    fail(`missing description for ${name}.${parameter}`);
  }
  return `${text} \`${parameter}\` — ${normalize(description)}`;
}

const files = readdirSync(toolsDir).filter((name) => name.endsWith(".js"));
const unmapped = files.map((name) => name.slice(0, -3)).filter((d) => !ORDER.includes(d));
if (unmapped.length > 0) {
  fail(`unmapped tool files: ${unmapped.join(", ")} — add them to ORDER and SKILL_FOR`);
}
const version = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")).version;

const stdio = await served(true);
const http = await served(false);
const httpOnly = [...http.keys()].filter((name) => !stdio.has(name));
if (httpOnly.length > 0) fail(`HTTP tools missing from stdio: ${httpOnly.join(", ")}`);

const groups = [];
for (const domain of ORDER) {
  const tools = (await defined(domain)).filter((tool) => stdio.has(tool.name));
  groups.push({
    domain,
    tools: tools.map((tool) => ({ ...tool, stdioOnly: !http.has(tool.name) })),
  });
}
const all = groups.flatMap((group) => group.tools);
const grouped = new Set();
for (const { name } of all) {
  if (grouped.has(name)) fail(`multiple tool definitions for ${name}`);
  grouped.add(name);
}
const ungrouped = [...stdio.keys()].filter((name) => !grouped.has(name));
if (ungrouped.length > 0) fail(`served tools in no group file: ${ungrouped.join(", ")}`);
const counts = {
  stdio: all.length,
  http: all.filter((tool) => !tool.stdioOnly).length,
  "stdio-only": all.filter((tool) => tool.stdioOnly).length,
};
for (const group of groups) {
  const skill = SKILL_FOR[group.domain];
  counts[skill] = (counts[skill] ?? 0) + group.tools.length;
}
const count = (key) => `<!--tools:${key}-->${counts[key]}<!--/tools-->`;

const index = [
  "# Every Brain tool, by job",
  "",
  `**Generated** by \`scripts/build-tool-index.mjs\` from the tools \`@brain-db/mcp\` ${version}`,
  "registers. Do not hand-edit.",
  "",
  "Each entry links to the owning skill section for the exact call and recovery.",
  "",
  `**${counts.http} tools** on a hosted (HTTP) server. A local stdio server adds the`,
  `${counts["stdio-only"]} marked _stdio only_, ${counts.stdio} in all.`,
  "",
];
for (const group of groups) {
  const skill = SKILL_FOR[group.domain];
  index.push(`## ${TITLE[group.domain]} — \`${skill}\``, "");
  for (const tool of group.tools) {
    const only = tool.stdioOnly ? " _stdio only._" : "";
    const guide = `../../${skill}/references/guide.md#${tool.name}`;
    index.push(
      `- **\`${tool.name}\`** — ${indexLine(tool.name)} [Guide](${guide}).${only}`,
    );
  }
  index.push("");
}

const toolsTs = [
  "/**",
  ` * The tools \`@brain-db/mcp\` ${version} registers, with the annotations its`,
  " * clients read for approval. Generated by `scripts/build-tool-index.mjs`; do not",
  " * hand-edit.",
  " */",
  "",
  "export type BrainTool = {",
  "  name: string;",
  "  /** `readOnlyHint`: the tool changes nothing. */",
  "  readOnly: boolean;",
  "  /** `destructiveHint`: the tool deletes or overwrites data. */",
  "  destructive: boolean;",
  "};",
  "",
  "export const BRAIN_TOOLS: readonly BrainTool[] = [",
  ...all.map(
    (tool) =>
      `  { name: "${tool.name}", readOnly: ${tool.annotations.readOnlyHint === true}, destructive: ${tool.annotations.destructiveHint !== false} },`,
  ),
  "];",
  "",
];

const expected = new Map([
  [INDEX, `${index.join("\n")}`],
  [TOOLS_TS, toolsTs.join("\n")],
]);
for (const path of COUNTED) {
  const source = expected.get(path) ?? readFileSync(join(root, path), "utf8");
  const replaced = source.replace(
    /<!--tools:([a-z-]+)-->\d+<!--\/tools-->/g,
    (_, key) => {
      if (counts[key] === undefined) fail(`${path}: unknown count key "${key}"`);
      return count(key);
    },
  );
  expected.set(path, replaced);
}

const stale = [];
for (const [path, text] of expected) {
  let current;
  try {
    current = readFileSync(join(root, path), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (current === text) continue;
  stale.push(path);
  if (process.argv.includes("--check")) continue;
  const destination = join(root, path);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  writeFileSync(temporary, text, { flag: "wx" });
  try {
    renameSync(temporary, destination);
  } finally {
    rmSync(temporary, { force: true });
  }
}

if (process.argv.includes("--check")) {
  if (stale.length > 0) {
    fail(
      `generated from @brain-db/mcp ${version} and stale: ${stale.join(", ")} — run node scripts/build-tool-index.mjs`,
    );
  }
} else {
  const rel = relative(process.cwd(), root) || ".";
  process.stdout.write(
    `@brain-db/mcp ${version}: ${counts.http} tools over HTTP, ${counts.stdio} on stdio; ${stale.length} file(s) updated in ${rel}\n`,
  );
}
