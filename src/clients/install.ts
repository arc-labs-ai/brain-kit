/**
 * Detecting and configuring each client.
 */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "jsonc-parser";
import { getStaticTOMLValue, parseTOML } from "toml-eslint-parser";
import { codexConfigPath, probeCodex, writeCodexConfig } from "./codex-config.js";
import { editCodexToml } from "./codex-toml.js";
import {
  NATIVE_STAGE,
  type NativeIntent,
  identity,
  optionalText,
} from "./install-ownership.js";
import {
  WriteError,
  bearerOf,
  isRemote,
  mergeServer,
  readServer,
  removeServer,
} from "./json.js";
import type { ConfigFile, ServerEntry } from "./json.js";
import {
  type RunResult,
  available,
  jsonFrom,
  looksUnsupported,
  reasonFrom,
  run,
} from "./run.js";
import type { ClientTarget, ServerSpec } from "./targets.js";

/** The npm package used by local stdio installs. */
export const SERVER_PACKAGE = "@brain-db/mcp";

/**
 * Pin the server range because unversioned npx reused a cached 0.3.2 build
 * with 49 tools, omitting tools shipped by the current 0.4.3 build.
 */
export const SERVER_PACKAGE_RANGE = "^0.4.3";

/** The npx package spec used to launch the local MCP server. */
export function serverPackageSpec(): string {
  return `${SERVER_PACKAGE}@${SERVER_PACKAGE_RANGE}`;
}

/**
 * The MCP server name written into every client.
 *
 * One constant, because it is written by `connect` and looked for by both
 * `doctor` and `disconnect`. It was a literal in three files, and a removal
 * that searches for a different string than the install wrote is a removal
 * that silently leaves the server behind.
 */
export const SERVER_NAME = "brain";

/**
 * The prefix every Brain API key carries.
 *
 * Used as evidence of ownership when removing a remote server: see
 * {@link ownsEntry}.
 */
export const KEY_PREFIX = "brain_";

/** The Claude Code marketplace and plugin this installs. */
export const MARKETPLACE = "arc-labs";
export const MARKETPLACE_SOURCE = "arc-labs-ai/brain-kit";

/**
 * This package's own checkout, or `undefined` when it cannot be established.
 *
 * Walks up from the compiled file to the `package.json` named `@brain-db/cli`,
 * which is a different number of levels in `src/` and in `dist/`.
 */
function ownPackageRoot(): string | undefined {
  try {
    let dir = dirname(fileURLToPath(import.meta.url));
    for (let up = 0; up < 6; up++) {
      if (isBrainKitRoot(dir)) return realpathSync(dir);
      const parent = resolve(dir, "..");
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // Unresolvable path or bundled build: no checkout is known.
  }
  return undefined;
}

/** Whether `dir` holds this package's `package.json`. */
function isBrainKitRoot(dir: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      name?: unknown;
    };
    return manifest.name === "@brain-db/cli";
  } catch {
    return false;
  }
}

/**
 * Where `connect` installs the Claude Code plugin from.
 *
 * - **directory**: the running CLI is a brain-kit source checkout or a local
 *   build of one — its root carries `.claude-plugin/marketplace.json`, which
 *   the published package does not ship. The plugin then comes from the same
 *   tree as the CLI, so the two always match.
 * - **github**: every other run, such as `npx @brain-db/cli`, installs from the
 *   published `arc-labs-ai/brain-kit` marketplace.
 */
export type PluginSource =
  | { kind: "directory"; path: string }
  | { kind: "github"; repo: string };

export function pluginSource(): PluginSource {
  const root = ownPackageRoot();
  if (root && existsSync(join(root, ...claudeMarketplaceManifest))) {
    return { kind: "directory", path: root };
  }
  return { kind: "github", repo: MARKETPLACE_SOURCE };
}

/** What `claude plugin marketplace add` takes for `source`. */
function sourceArgument(source: PluginSource): string {
  return source.kind === "directory" ? source.path : source.repo;
}

/**
 * Whether a registered marketplace location is one of ours: the published
 * repository, or a brain-kit checkout (identified by its `package.json`, by
 * resolved path, never by name prefix).
 */
function isOurLocation(where: string): boolean {
  if (where === MARKETPLACE_SOURCE) return true;
  try {
    return isBrainKitRoot(realpathSync(where));
  } catch {
    return false;
  }
}

/** Whether a registered marketplace location is exactly `source`. */
function isSameSource(where: string, source: PluginSource): boolean {
  if (source.kind === "github") return where === source.repo;
  try {
    return realpathSync(where) === realpathSync(source.path);
  } catch {
    return false;
  }
}
export const PLUGIN = "brain";

export type Outcome = {
  client: ClientTarget;
  status: "configured" | "skipped" | "failed";
  /** One line, written for a terminal. */
  detail: string;
};

/** Whether this machine appears to have `target` installed. */
export function detect(target: ClientTarget): boolean {
  if (target.evidence.some((p) => existsSync(p))) return true;
  // A CLI can be installed with no config directory yet — a fresh `codex`
  // that has never been run. Its binary is the better evidence.
  const writer = target.writer;
  if (writer.kind === "codex-toml" || writer.kind === "plugin") {
    return available(writer.bin);
  }
  return false;
}

function stdioForRemote(
  spec: Extract<ServerSpec, { transport: "http" }>,
): Extract<ServerSpec, { transport: "stdio" }> {
  return {
    transport: "stdio",
    name: spec.name,
    command: "npx",
    args: ["-y", serverPackageSpec(), "--stdio"],
    env: {
      BRAIN_MCP_BACKEND_URL: spec.backendUrl,
      BRAIN_MCP_API_KEY: spec.apiKey,
      ...(spec.space === undefined ? {} : { BRAIN_SPACE: spec.space }),
    },
  };
}

/**
 * Configure an app for a connect grant. Claude Desktop receives hosted grants
 * over local stdio. Other apps use the supplied spec with {@link install}.
 */
export function installForConnect(
  target: ClientTarget,
  spec: ServerSpec,
  dryRun: boolean,
  checkpoint?: Checkpoint,
): Outcome {
  return install(target, connectSpec(target, spec), dryRun, checkpoint);
}

function connectSpec(target: ClientTarget, spec: ServerSpec): ServerSpec {
  return target.id === "claude-desktop" && spec.transport === "http"
    ? stdioForRemote(spec)
    : spec;
}

type Checkpoint = (intent: NativeIntent) => void;

export function fileInstallIntent(
  target: ClientTarget,
  spec: ServerSpec,
  before: string | null,
) {
  const writer = target.writer;
  const effective = connectSpec(target, spec);
  let entry: unknown;
  if (writer.kind === "json") {
    entry = writer.entry(effective);
  } else if (writer.kind === "codex-toml") {
    const probe = probeCodex(writer.bin);
    if (probe.kind === "failed") return probe;
    const native =
      effective.transport === "http" && probe.kind === "stdio"
        ? stdioForRemote(effective)
        : effective;
    const source = optionalText(serverLocation(target)) ?? "";
    const parsed = getStaticTOMLValue(parseTOML(editCodexToml(source, native)));
    const servers: unknown = parsed.mcp_servers;
    if (!isRecord(servers) || !(SERVER_NAME in servers))
      throw new Error("Missing planned MCP entry");
    entry = servers[SERVER_NAME];
  } else {
    throw new Error("Claude Code uses native install checkpoints");
  }
  return {
    kind: "intent",
    intent: {
      stage: NATIVE_STAGE.CONFIGURATION,
      before,
      after: identity(entry),
      marketplace: null,
    },
  } as const;
}

export function observeInstall(target: ClientTarget, intent: NativeIntent) {
  if (target.writer.kind !== "plugin") return { server: serverIdentity(target) ?? null };
  const { bin } = target.writer;
  const market = marketplaceState(bin);
  if (market.kind === "foreign") throw new Error("Could not identify the marketplace");
  const snapshot = claudePluginSnapshot(bin);
  if (snapshot.kind === "unreadable") throw new Error(snapshot.reason);
  const marketplace = market.where === undefined ? null : identity(market.where);
  if (snapshot.kind === "absent") return { server: null, marketplace };
  return {
    server: snapshot.fingerprint,
    marketplace,
    refreshOwner: snapshot.refreshOwner,
    stable:
      intent.stage === NATIVE_STAGE.INSTALL || intent.stage === NATIVE_STAGE.REFRESH
        ? snapshot.stable
        : undefined,
  };
}

/** Configure `target` for `spec`. */
export function install(
  target: ClientTarget,
  spec: ServerSpec,
  dryRun: boolean,
  checkpoint?: Checkpoint,
): Outcome {
  const writer = target.writer;

  // Can this client even express this transport? Asked before anything is
  // written, because the answer for Claude Code is "yes" and the answer for
  // Claude Desktop is "no, and writing it anyway loses your other servers".
  if (!target.transports.includes(spec.transport)) {
    const step = target.manual?.(spec);
    return {
      client: target,
      status: "skipped",
      detail: step
        ? `cannot be configured for ${spec.transport} from a config file — ${step}`
        : `does not support ${spec.transport} servers`,
    };
  }

  if (dryRun) {
    const where =
      writer.kind === "json"
        ? writer.path
        : writer.kind === "plugin"
          ? `plugin ${PLUGIN}@${MARKETPLACE} from ${sourceArgument(pluginSource())}`
          : codexConfigPath();
    return { client: target, status: "skipped", detail: `would configure ${where}` };
  }
  switch (writer.kind) {
    case "json":
      return viaJson(target, writer, spec);
    case "codex-toml": {
      const probe = probeCodex(writer.bin);
      if (probe.kind === "failed") {
        return { client: target, status: "failed", detail: probe.detail };
      }
      const effective =
        spec.transport === "http" && probe.kind === "stdio" ? stdioForRemote(spec) : spec;
      return { client: target, ...writeCodexConfig(effective) };
    }
    case "plugin":
      return viaPlugin(target, writer.bin, spec, checkpoint);
  }
}

/** Merge the server into a JSON config, in that client's own spelling. */
function viaJson(
  target: ClientTarget,
  writer: ConfigFile & { entry: (spec: ServerSpec) => ServerEntry },
  spec: ServerSpec,
): Outcome {
  try {
    const result = mergeServer(writer, spec.name, writer.entry(spec));
    return {
      client: target,
      status: "configured",
      // The transport is named per client, not only once for the run. A client
      // on the local stdio path pays a cold `npx` on every start and runs
      // whatever build that machine last fetched, and that is worth seeing on
      // the line that says it worked.
      detail: `${result.replaced ? "updated" : "added"} ${result.path} — ${
        spec.transport === "http" ? "remote over HTTP" : "local stdio"
      }`,
    };
  } catch (err) {
    return {
      client: target,
      status: "failed",
      detail: err instanceof WriteError ? err.message : String(err),
    };
  }
}

/** Configure the user-scoped Claude Code plugin for the approved workspace. */
function viaPlugin(
  target: ClientTarget,
  bin: string,
  spec: ServerSpec,
  checkpoint?: Checkpoint,
): Outcome {
  const fail = (detail: string): Outcome => ({
    client: target,
    status: "failed",
    detail,
  });
  if (spec.transport !== "http" || !spec.space) {
    return fail(
      "Claude Code requires a Brain MCP HTTP endpoint and an approved space. Reconnect and select a space.",
    );
  }
  if (!available(bin)) {
    return fail(
      `\`${bin}\` is not on PATH. Install Claude Code, or skip it with --client.`,
    );
  }

  const route = standaloneClaudeRoute(bin, spec.name);
  if (route === "present") {
    return fail(
      `a standalone MCP server called "${spec.name}" already exists. Rename it, then run connect again.`,
    );
  }
  if (route === "unreadable") {
    return fail(
      "could not check Claude Code for a conflicting MCP entry. Check `claude mcp get brain`, then run connect again.",
    );
  }

  const source = pluginSource();
  const initial = claudePluginSnapshot(bin);
  if (initial.kind === "unreadable") return fail(initial.reason);
  const before = initial.kind === "absent" ? null : initial.fingerprint;
  let marketplace: string | null = null;
  const marketplaceFailure = ensureMarketplace(
    bin,
    source,
    checkpoint &&
      (() => {
        marketplace = identity(sourceArgument(source));
        checkpoint({
          stage: NATIVE_STAGE.MARKETPLACE,
          before,
          after: null,
          marketplace,
        });
      }),
  );
  if (marketplaceFailure) return fail(marketplaceFailure);

  const id = `${PLUGIN}@${MARKETPLACE}`;
  const firstInstall = initial.kind === "absent";
  const stage = firstInstall ? NATIVE_STAGE.INSTALL : NATIVE_STAGE.REFRESH;
  const fetched = fetchMarketplace(bin);
  if (fetched) return fail(fetched);
  const optionsIdentity = firstInstall ? emptyClaudeOptions : initial.optionsIdentity;
  const expected = plannedClaudePlugin(
    bin,
    serverLocation(target),
    source,
    optionsIdentity,
  );
  if (!expected) return fail(`Could not verify the planned Brain plugin (${stage}).`);
  const observed = claudePluginSnapshot(bin);
  if (
    observed.kind === "unreadable" ||
    (observed.kind === "absent" ? null : observed.fingerprint) !== before
  ) {
    return fail(`The active Brain plugin changed before native mutation (${stage}).`);
  }

  checkpoint?.({
    stage,
    before,
    after: expected,
    marketplace,
    refreshOwner: firstInstall ? undefined : initial.refreshOwner,
  });
  const refreshed = firstInstall ? installPlugin(bin, id) : refreshPlugin(bin, id);
  if (refreshed.kind === "failed") return fail(refreshed.detail);

  const snapshot = claudePluginSnapshot(bin, spec);
  if (
    snapshot.kind === "absent" ||
    snapshot.kind === "unreadable" ||
    !snapshot.planned ||
    snapshot.stable !== expected
  ) {
    return fail(`Could not verify the Brain plugin after native mutation (${stage}).`);
  }
  checkpoint?.({
    stage: NATIVE_STAGE.OPTIONS,
    before: snapshot.fingerprint,
    after: snapshot.planned,
    marketplace,
  });
  const stored = storePluginConfig(bin, id, spec);
  if (stored.status === "failed") {
    return { client: target, status: "failed", detail: stored.detail };
  }

  const notes = [stored.detail];
  if (refreshed.kind === "updated") notes.push(refreshed.detail);
  return {
    client: target,
    status: "configured",
    detail: `plugin ${PLUGIN} installed — ${notes.join("; ")}`,
  };
}

type Refresh =
  | { kind: "current" }
  | { kind: "updated"; detail: string }
  | { kind: "failed"; detail: string };

function fetchMarketplace(bin: string): string | undefined {
  const fetched = run(bin, ["plugin", "marketplace", "update", MARKETPLACE], {
    timeoutMs: 120_000,
  });
  if (fetched.code === 0) return undefined;
  return fetched.timedOut
    ? `refreshing the ${MARKETPLACE} marketplace timed out — check your network, then run connect again`
    : `could not refresh the ${MARKETPLACE} marketplace. Check its source and run connect again.`;
}

function installPlugin(bin: string, id: string): Refresh {
  const result = run(bin, ["plugin", "install", id, "--scope", "user", "--json"]);
  if (result.code === 0) return { kind: "current" };
  return {
    kind: "failed",
    detail: looksUnsupported(result)
      ? "this version of Claude Code cannot install plugins non-interactively — update it, then run connect again"
      : "could not install the Brain plugin. Check Claude Code’s plugin settings and run connect again.",
  };
}

function refreshPlugin(bin: string, id: string): Refresh {
  const updated = run(bin, ["plugin", "update", id, "--scope", "user", "--json"], {
    timeoutMs: 120_000,
  });
  const answer = jsonFrom(updated);
  const outcome = isRecord(answer) ? answer.updateOutcome : undefined;
  if (updated.code !== 0) {
    return {
      kind: "failed",
      detail:
        "could not update the installed Brain plugin. Check Claude Code’s plugin settings and run connect again.",
    };
  }
  if (outcome === "updated" && isRecord(answer)) {
    const from = typeof answer.oldVersion === "string" ? answer.oldVersion : "?";
    const to = typeof answer.newVersion === "string" ? answer.newVersion : "?";
    return {
      kind: "updated",
      detail: `updated from ${from} to ${to}; restart Claude Code to load it`,
    };
  }
  return { kind: "current" };
}

/** Send workspace options through stdin to Claude Code's option store. */
function storePluginConfig(
  bin: string,
  id: string,
  spec: Extract<ServerSpec, { transport: "http" }>,
): { status: "configured" | "failed"; detail: string } {
  const values = claudeOptions(spec);
  const saved = run(bin, ["plugin", "configure", id, "--values-stdin", "--json"], {
    input: `${JSON.stringify(values)}\n`,
  });
  const receipt = jsonFrom(saved);
  const names = isRecord(receipt) && Array.isArray(receipt.saved) ? receipt.saved : [];
  const missing = claudeOptionNames.filter((name) => !names.includes(name));
  const storageRefused = [saved.stderr, saved.stdout].some((output) =>
    output.includes(
      `Failed to save sensitive plugin options for ${id} to secure storage`,
    ),
  );
  return saved.code === 0 && missing.length === 0
    ? { status: "configured", detail: "workspace options saved" }
    : {
        status: "failed",
        detail: storageRefused
          ? "could not save Brain plugin options; Claude Code’s secure storage refused the API key. Check access to your credential store and run connect again"
          : saved.code === 0
            ? `could not save Brain plugin options: missing confirmation for ${missing.join(", ")}`
            : "could not save Brain plugin options; check the installed Claude Code version and run connect again",
      };
}

/**
 * The folder Claude Code loads the user-scoped Brain plugin from: the
 * marketplace folder for a directory marketplace (it loads in place), else the
 * versioned cache copy. Undefined when the plugin is not installed or the CLI
 * cannot say.
 */
export function activePluginFolder(
  bin = "claude",
  id = `${PLUGIN}@${MARKETPLACE}`,
): string | undefined {
  const listed = run(bin, ["plugin", "list", "--json"], { timeoutMs: 30_000 });
  if (listed.code !== 0) return undefined;
  const plugins = jsonFrom(listed);
  if (!Array.isArray(plugins)) return undefined;
  const plugin = plugins.find(
    (entry): entry is Readonly<Record<string, unknown>> =>
      isRecord(entry) && entry.id === id && entry.scope === "user",
  );
  if (!plugin) return undefined;
  return [plugin.readFromFolder, plugin.installPath].find(
    (path): path is string => typeof path === "string" && path.trim().length > 0,
  );
}

function validClaudeWorkspace(manifest: Readonly<Record<string, unknown>>): boolean {
  const { userConfig, mcpServers } = manifest;
  if (!isRecord(userConfig) || !isRecord(mcpServers)) return false;
  if (
    !Object.keys(userConfig).every((name) =>
      claudeOptionNames.some((known) => known === name),
    )
  )
    return false;
  for (const name of claudeOptionNames) {
    const option = userConfig[name];
    if (
      !isRecord(option) ||
      option.type !== "string" ||
      (name === "api_key" && option.sensitive !== true)
    )
      return false;
  }
  const server = mcpServers[SERVER_NAME];
  if (!isRecord(server) || !isRecord(server.headers)) return false;
  return (
    server.type === "http" &&
    server.url === "${user_config.mcp_url}" &&
    server.headers.Authorization === "Bearer ${user_config.api_key}" &&
    server.headers["X-Brain-Space"] === "${user_config.brain_space}" &&
    server.headers["X-Brain-Subject"] === "${user_config.subject}"
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Use the configured Brain source without removing any marketplace registration. */
function ensureMarketplace(
  bin: string,
  source: PluginSource,
  beforeAdd?: () => void,
): string | undefined {
  const state = findMarketplace(bin, MARKETPLACE);
  const wanted = sourceArgument(source);
  if (state === undefined) {
    return "could not read Claude Code’s marketplace list. Check `claude plugin marketplace list --json`, then run connect again.";
  }
  if (state.kind !== "absent") {
    if (state.kind === "ours" && state.where && isSameSource(state.where, source)) {
      return undefined;
    }
    return `a marketplace called "${MARKETPLACE}" is already registered ${state.where ? `from ${state.where}` : "from an unknown source"}. Resolve the marketplace conflict in Claude Code, then run connect again.`;
  }

  beforeAdd?.();
  const added = run(bin, ["plugin", "marketplace", "add", wanted], {
    timeoutMs: 120_000,
  });
  if (added.code === 0) return undefined;
  if (added.timedOut) {
    return `adding the ${MARKETPLACE} marketplace timed out — check your network, or add it yourself with \`${bin} plugin marketplace add ${wanted}\``;
  }
  return `could not add the ${MARKETPLACE} marketplace. Check \`${bin} plugin marketplace add ${wanted}\` and run connect again.`;
}

/**
 * Whether `name` is registered, where it points, and whether that is us.
 *
 * `where` is carried because a removal has to explain a refusal: "registered
 * from somewhere else" is not actionable, and "registered from
 * /Users/you/src/brain-kit" is.
 */
export type MarketplaceState = {
  kind: "ours" | "foreign" | "absent";
  where: string | undefined;
  installLocation?: string;
};

/** Whether `name` is registered, and whether it points at our source. */
function findMarketplace(bin: string, name: string): MarketplaceState | undefined {
  const listed = run(bin, ["plugin", "marketplace", "list", "--json"], {
    timeoutMs: 30_000,
  });
  const parsed = jsonFrom(listed);
  if (listed.code !== 0 || !Array.isArray(parsed)) return undefined;
  const entry = parsed.find(
    (m): m is Record<string, unknown> =>
      typeof m === "object" && m !== null && (m as { name?: unknown }).name === name,
  );
  if (!entry) return { kind: "absent", where: undefined };
  // A GitHub marketplace reports `repo`; one added from a checkout reports
  // `path`.
  const where =
    typeof entry.repo === "string"
      ? entry.repo
      : typeof entry.path === "string"
        ? entry.path
        : undefined;
  // Ours means the published repository or a brain-kit checkout. A wrong
  // "ours" is destructive (`marketplace remove` uninstalls every plugin from
  // it), so anything unrecognised is foreign.
  if (where !== undefined && isOurLocation(where))
    return {
      kind: "ours",
      where,
      installLocation:
        typeof entry.installLocation === "string" ? entry.installLocation : undefined,
    };
  return { kind: "foreign", where };
}

/** Where the Claude Code marketplace we install from currently points. */
export function marketplaceState(bin: string): MarketplaceState {
  return findMarketplace(bin, MARKETPLACE) ?? { kind: "foreign", where: undefined };
}

/** What `target` currently has configured, for `doctor`. */
export function inspect(
  target: ClientTarget,
  name: string,
): { configured: boolean; where: string } {
  const writer = target.writer;
  switch (writer.kind) {
    case "json":
      return {
        configured: readServer(writer, name) !== undefined,
        where: writer.path,
      };
    case "codex-toml": {
      const listed = run(writer.bin, ["mcp", "list"], { timeoutMs: 30_000 });
      return {
        configured: !listed.missing && listed.stdout.includes(name),
        where: `\`${writer.bin} mcp list\``,
      };
    }
    case "plugin": {
      const listed = run(writer.bin, ["plugin", "list", "--json"], {
        timeoutMs: 30_000,
      });
      return {
        configured: !listed.missing && `${listed.stdout}`.includes(PLUGIN),
        where: `plugin ${PLUGIN}@${MARKETPLACE}`,
      };
    }
  }
}

/**
 * What a removal did, per client.
 *
 * A separate union from {@link Outcome} rather than a reused one, because the
 * states genuinely differ: an install can be "skipped", a removal can find
 * **somebody else's** server under our name — and `kept` has to be impossible
 * to confuse with `removed` in both the code and the output.
 */
export type Removal = {
  client: ClientTarget;
  status: "removed" | "would" | "absent" | "kept" | "failed";
  /** One line, written for a terminal. */
  detail: string;
};

/**
 * Whether a config entry is one `connect` wrote.
 *
 * The name cannot be the evidence. `brain` is a plausible name for somebody
 * else's server, and a removal that goes by name alone deletes it — the same
 * reasoning as {@link isOurs}, which guards the Claude Code path, applied to
 * the files we edit directly.
 *
 * - A **remote** entry is ours when its bearer is a Brain key. Not when its
 *   URL matches a hostname we know: self-hosted users point at their own, and
 *   refusing to clean up after them would make this command useless to exactly
 *   the people most likely to run it.
 * - A **local** entry is ours when it runs our package.
 */
export function ownsEntry(entry: ServerEntry): boolean {
  if (isRemote(entry)) return bearerOf(entry).startsWith(KEY_PREFIX);
  return [entry.command, ...(entry.args ?? [])].join(" ").includes(SERVER_PACKAGE);
}

export function serverLocation(target: ClientTarget): string {
  const writer = target.writer;
  switch (writer.kind) {
    case "json":
      return resolve(writer.path);
    case "codex-toml":
      return resolve(codexConfigPath());
    case "plugin":
      return resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"));
  }
}

function configuredServers(target: ClientTarget): Record<string, unknown> {
  const writer = target.writer;
  if (writer.kind === "plugin") throw new Error("Plugin options are opaque");
  const source = optionalText(serverLocation(target));
  if (source === undefined) return {};
  const errors: Parameters<typeof parse>[1] = [];
  const config: unknown =
    writer.kind === "json"
      ? parse(source.trim() ? source : "{}", errors, { allowTrailingComma: true })
      : getStaticTOMLValue(parseTOML(source));
  if (errors.length || !isRecord(config)) throw new Error("Unreadable MCP config");
  const servers = config[writer.kind === "json" ? writer.key : "mcp_servers"];
  if (servers === undefined) return {};
  if (!isRecord(servers)) throw new Error("Unreadable MCP servers");
  return servers;
}

export function serverIdentity(
  target: ClientTarget,
  expectedRefreshOwner?: string,
): string | undefined {
  const writer = target.writer;
  if (writer.kind !== "plugin") {
    const entry = configuredServers(target)[SERVER_NAME];
    return entry === undefined ? undefined : identity(entry);
  }
  const snapshot = claudePluginSnapshot(writer.bin);
  if (snapshot.kind === "unreadable") throw new Error(snapshot.reason);
  if (snapshot.kind === "absent") return undefined;
  if (
    expectedRefreshOwner !== undefined &&
    snapshot.refreshOwner === expectedRefreshOwner
  )
    return expectedRefreshOwner;
  return snapshot.fingerprint;
}

function standaloneClaudeRoute(bin: string, name: string) {
  const result = run(bin, ["mcp", "get", name], { timeoutMs: 30_000 });
  if (result.code === 0) return "present";
  const absent = `No MCP server named "${name}".`;
  return result.code === 1 &&
    !result.timedOut &&
    [result.stdout, result.stderr].some((output) => output.trimStart().startsWith(absent))
    ? "absent"
    : "unreadable";
}

type ClaudePluginSnapshot =
  | { kind: "absent" }
  | { kind: "unreadable"; reason: string }
  | ({ kind: "incomplete" } & PluginProof)
  | ({
      kind: "active";
      mcpUrl: string;
      backendUrl: string;
      space: string;
      key: string;
    } & PluginProof);

type PluginProof = {
  fingerprint: string;
  optionsIdentity: string;
  stable: string;
  refreshOwner?: string;
  planned?: string;
};

const claudeManifestPath = [".claude-plugin", "plugin.json"] as const;
const claudeOptionNames = [
  "api_key",
  "brain_url",
  "brain_space",
  "mcp_url",
  "subject",
] as const;
const DEFAULT_CLAUDE_SUBJECT = "user";

function claudeOptions(
  spec: Extract<ServerSpec, { transport: "http" }>,
): Record<(typeof claudeOptionNames)[number], string> {
  return {
    api_key: spec.apiKey,
    brain_url: spec.backendUrl,
    brain_space: spec.space ?? "",
    mcp_url: spec.url,
    subject: DEFAULT_CLAUDE_SUBJECT,
  };
}

const emptyClaudeOptions = identity(claudeOptionNames.map(() => ""));
const claudeMarketplaceManifest = [".claude-plugin", "marketplace.json"] as const;
const claudePluginSourcePath = "./clients/claude-code";

function pluginManifest(root: string): unknown {
  return JSON.parse(readFileSync(join(root, ...claudeManifestPath), "utf8"));
}

function plannedClaudePlugin(
  bin: string,
  profile: string,
  source: PluginSource,
  optionsIdentity: string,
): string | undefined {
  const market = marketplaceState(bin);
  if (
    market.kind !== "ours" ||
    !market.where ||
    !market.installLocation ||
    !isSameSource(market.where, source)
  )
    return undefined;
  try {
    const checkout = realpathSync(market.installLocation);
    if (source.kind === "directory" && checkout !== source.path) return undefined;
    const index: unknown = JSON.parse(
      readFileSync(join(checkout, ...claudeMarketplaceManifest), "utf8"),
    );
    if (!isRecord(index) || index.name !== MARKETPLACE || !Array.isArray(index.plugins))
      return undefined;
    const entries = index.plugins.filter(
      (entry) => isRecord(entry) && entry.name === PLUGIN,
    );
    if (entries.length !== 1 || entries[0].source !== claudePluginSourcePath)
      return undefined;
    const root = realpathSync(join(checkout, entries[0].source));
    if (root !== join(checkout, claudePluginSourcePath)) return undefined;
    const manifest = pluginManifest(root);
    if (
      !isRecord(manifest) ||
      manifest.name !== PLUGIN ||
      !validClaudeWorkspace(manifest) ||
      typeof manifest.version !== "string" ||
      !/^[\w][\w.+-]*$/.test(manifest.version)
    )
      return undefined;
    const installPath = join(
      profile,
      "plugins",
      "cache",
      MARKETPLACE,
      PLUGIN,
      manifest.version,
    );
    return identity([
      market.where,
      checkout,
      manifest.version,
      installPath,
      source.kind === "directory" ? root : installPath,
      manifest,
      optionsIdentity,
    ]);
  } catch {
    return undefined;
  }
}

export function claudePluginSnapshot(
  bin: string,
  intended?: Extract<ServerSpec, { transport: "http" }>,
): ClaudePluginSnapshot {
  const unreadable = (reason: string): ClaudePluginSnapshot => ({
    kind: "unreadable",
    reason,
  });
  const listed = run(bin, ["plugin", "list", "--json"], { timeoutMs: 30_000 });
  const plugins = jsonFrom(listed);
  if (
    listed.code !== 0 ||
    !Array.isArray(plugins) ||
    !plugins.every((entry) => isRecord(entry) && typeof entry.id === "string")
  )
    return unreadable("Could not read the Claude Code plugin list");

  const route = standaloneClaudeRoute(bin, SERVER_NAME);
  if (route !== "absent")
    return unreadable(
      route === "present"
        ? "A standalone Brain MCP entry conflicts with the Claude Code plugin"
        : "Could not check Claude Code for a conflicting MCP entry",
    );

  const id = `${PLUGIN}@${MARKETPLACE}`;
  const matching = plugins.filter((entry) => isRecord(entry) && entry.id === id);
  const [plugin] = matching;
  const competitors = plugins.some(
    (entry) =>
      isRecord(entry) &&
      entry.id !== id &&
      entry.enabled !== false &&
      (entry.mcpServerNamespace === PLUGIN ||
        (typeof entry.id === "string" && entry.id.startsWith(`${PLUGIN}@`))),
  );
  if (competitors) return unreadable("Ambiguous Brain plugin");
  if (matching.length === 0) return { kind: "absent" };
  const market = marketplaceState(bin);
  if (
    matching.length !== 1 ||
    !isRecord(plugin) ||
    plugin.scope !== "user" ||
    plugin.enabled !== true ||
    market.kind !== "ours" ||
    !market.where
  ) {
    return unreadable("Could not identify one enabled user-scoped Brain plugin");
  }

  try {
    const folder = [plugin.readFromFolder, plugin.installPath].find(
      (path): path is string => typeof path === "string" && path.length > 0,
    );
    if (!folder) return unreadable("Could not locate the active Brain plugin");
    const root = realpathSync(folder);
    const manifest = pluginManifest(root);
    const names = claudeOptionNames;
    if (
      !isRecord(manifest) ||
      !validClaudeWorkspace(manifest) ||
      !isRecord(plugin.mcpServers) ||
      identity(plugin.mcpServers) !== identity(manifest.mcpServers)
    ) {
      return unreadable("Could not identify the active Brain plugin options");
    }
    const report = run(bin, ["plugin", "configure", id, "--json"], { timeoutMs: 30_000 });
    const stored = jsonFrom(report);
    if (
      report.code !== 0 ||
      !isRecord(stored) ||
      stored.pluginId !== id ||
      !Array.isArray(stored.configured) ||
      !isRecord(stored.inputs)
    ) {
      return unreadable("Could not read Claude Code’s Brain plugin option status");
    }
    const { inputs, configured } = stored;
    const result = run(
      process.execPath,
      [join(root, "hooks", "brain-hook.mjs"), "read-options"],
      {
        input: JSON.stringify({ bin, root }),
        timeoutMs: 15_000,
      },
    );
    const options = jsonFrom(result);
    const hasOptions = (
      value: unknown,
    ): value is Record<(typeof names)[number], string> =>
      isRecord(value) && names.every((name) => typeof value[name] === "string");
    if (
      result.code !== 0 ||
      !hasOptions(options) ||
      !names.slice(1).every((name) => options[name] === (inputs[name] ?? "")) ||
      Boolean(options.api_key) !== configured.includes("api_key")
    ) {
      return unreadable("Claude Code did not attest the active Brain plugin options");
    }

    const key = options.api_key;
    if (key && !key.startsWith(KEY_PREFIX))
      return unreadable("The active Claude Code plugin credential is invalid");

    const checkout = market.installLocation ? realpathSync(market.installLocation) : null;
    const provenance = [market.where, checkout, plugin.version, plugin.installPath, root];

    const optionIdentity = (values: typeof options) =>
      identity(names.map((name) => values[name]));
    const fingerprint = (values: typeof options, document = manifest) =>
      identity([
        [...provenance, document],
        plugin.installedAt,
        plugin.lastUpdated,
        optionIdentity(values),
      ]);
    const optionsIdentity = optionIdentity(options);
    const proof: PluginProof = {
      fingerprint: fingerprint(options),
      optionsIdentity,
      stable: identity([...provenance, manifest, optionsIdentity]),
    };
    // A directory version change may use the installed cache to prove prior ownership.
    if (
      checkout === market.where &&
      root === join(checkout, claudePluginSourcePath) &&
      typeof plugin.installPath === "string" &&
      manifest.version !== plugin.version &&
      existsSync(join(plugin.installPath, ...claudeManifestPath))
    ) {
      const cached = pluginManifest(plugin.installPath);
      if (
        isRecord(cached) &&
        cached.version === plugin.version &&
        identity(cached.mcpServers) === identity(manifest.mcpServers)
      ) {
        proof.refreshOwner = fingerprint(options, cached);
      }
    }
    if (intended?.space) {
      proof.planned = fingerprint(claudeOptions(intended));
    }
    const { mcp_url: mcpUrl, brain_url: backendUrl, brain_space: space } = options;
    if (!mcpUrl || !backendUrl || !space || !key) {
      return { kind: "incomplete", ...proof };
    }
    return { kind: "active", ...proof, mcpUrl, backendUrl, space, key };
  } catch {
    return unreadable("Could not read the active Brain plugin");
  }
}

export function mightUseCredential(
  target: ClientTarget,
  key: string,
  removing: string | undefined,
): boolean {
  if (target.writer.kind === "plugin") {
    const location = serverLocation(target);
    const defaultLocation = join(homedir(), ".claude");
    const profiles = new Set([location, defaultLocation]);
    for (const path of new Set([
      join(homedir(), ".claude.json"),
      resolve(".mcp.json"),
      ...[...profiles].map((profile) => join(profile, ".claude.json")),
      ...[...profiles].map((profile) => join(profile, "settings.json")),
    ])) {
      const source = optionalText(path);
      if (source === undefined) continue;
      const config: unknown = JSON.parse(source);
      if (!isRecord(config)) throw new Error("Unreadable Claude Code config");
      const serialized = JSON.stringify(config);
      if (
        serialized.includes(key) ||
        (serialized.includes('"mcpServers"') && /\$/.test(serialized))
      )
        return true;
    }
    if (location !== defaultLocation && existsSync(defaultLocation)) return true;
    if (!available(target.writer.bin) && !detect(target) && !existsSync(location))
      return false;
    const snapshot = claudePluginSnapshot(target.writer.bin);
    if (removing !== undefined) {
      return snapshot.kind !== "active" || snapshot.fingerprint !== removing;
    }
    switch (snapshot.kind) {
      case "unreadable":
        return true;
      case "absent":
        return storedConfigRemains(target.writer.bin, `${PLUGIN}@${MARKETPLACE}`);
      case "incomplete":
        return true;
      case "active":
        return snapshot.key === key;
    }
  }
  const servers = configuredServers(target);
  if (removing !== undefined && identity(servers[SERVER_NAME]) !== removing) return true;
  return Object.entries(servers).some(([name, entry]) => {
    if (name === SERVER_NAME && removing !== undefined && identity(entry) === removing)
      return false;
    const config = JSON.stringify(entry);
    return (
      config.includes(key) ||
      /\$|bearer_token_env_var|env_http_headers|env_vars/.test(config)
    );
  });
}

/** Undo what {@link install} did to `target`. */
export function uninstall(target: ClientTarget, dryRun: boolean): Removal {
  const writer = target.writer;
  switch (writer.kind) {
    case "json":
      return fromJson(target, writer, dryRun);
    case "codex-toml":
      return fromCli(target, writer.bin, dryRun);
    case "plugin":
      return fromPlugin(target, writer.bin, dryRun);
  }
}

/** Take our entry out of a JSON config, leaving everything else in it. */
function fromJson(target: ClientTarget, file: ConfigFile, dryRun: boolean): Removal {
  const { path } = file;
  const entry = readServer(file, SERVER_NAME);
  if (!entry) {
    return {
      client: target,
      status: "absent",
      detail: `no "${SERVER_NAME}" server in ${path}`,
    };
  }
  if (!ownsEntry(entry)) {
    return {
      client: target,
      status: "kept",
      detail: `the "${SERVER_NAME}" server in ${path} is not one of ours — left alone`,
    };
  }
  if (dryRun) {
    return {
      client: target,
      status: "would",
      detail: `would remove "${SERVER_NAME}" from ${path}`,
    };
  }
  try {
    return removeServer(file, SERVER_NAME)
      ? { client: target, status: "removed", detail: path }
      : { client: target, status: "absent", detail: `nothing to remove in ${path}` };
  } catch (err) {
    return {
      client: target,
      status: "failed",
      detail: err instanceof WriteError ? err.message : String(err),
    };
  }
}

/** Remove the Brain server by name using the client's MCP CLI. */
function fromCli(target: ClientTarget, bin: string, dryRun: boolean): Removal {
  if (!available(bin)) {
    return {
      client: target,
      status: "failed",
      detail: `\`${bin}\` is not on PATH, so its config could not be edited — remove the "${SERVER_NAME}" server by hand`,
    };
  }
  try {
    if (serverIdentity(target) === undefined) {
      return { client: target, status: "absent", detail: "No Brain MCP entry in Codex." };
    }
  } catch {
    return {
      client: target,
      status: "failed",
      detail: "Could not read the Codex MCP entry.",
    };
  }
  if (dryRun) {
    return {
      client: target,
      status: "would",
      detail: `would run \`${bin} mcp remove ${SERVER_NAME}\``,
    };
  }
  const result = run(bin, ["mcp", "remove", SERVER_NAME], { timeoutMs: 20_000 });
  if (result.code !== 0) {
    return {
      client: target,
      status: "failed",
      detail: looksUnsupported(result)
        ? `this version of \`${bin}\` does not support \`mcp remove\` — update it, or remove the server by hand`
        : reasonFrom(result),
    };
  }
  return { client: target, status: "removed", detail: `via \`${bin} mcp remove\`` };
}

/** Uninstall the Claude Code plugin, which is the whole install on that path. */
function fromPlugin(target: ClientTarget, bin: string, dryRun: boolean): Removal {
  if (!available(bin)) {
    return {
      client: target,
      status: "failed",
      detail: `\`${bin}\` is not on PATH, so the plugin could not be uninstalled`,
    };
  }
  const id = `${PLUGIN}@${MARKETPLACE}`;
  if (dryRun) {
    return { client: target, status: "would", detail: `would uninstall plugin ${id}` };
  }

  const result = run(bin, ["plugin", "uninstall", id, "--scope", "user", "--json"], {
    timeoutMs: 60_000,
  });
  switch (pluginOutcome(result)) {
    case "absent":
      return {
        client: target,
        status: "absent",
        detail: `plugin ${id} is not installed`,
      };
    case "failed":
      return {
        client: target,
        status: "failed",
        detail: looksUnsupported(result)
          ? `this version of Claude Code cannot uninstall plugins non-interactively — update it, or remove ${id} from /plugin`
          : reasonFrom(result),
      };
    case "ok":
      break;
  }

  return { client: target, status: "removed", detail: `plugin ${id} removed` };
}

/**
 * What a `plugin uninstall --json` run actually says.
 *
 * Read from the JSON and not from the exit code, because the two questions
 * that matter here — "was it even installed" and "could it not be removed" —
 * are one field apart in the JSON (`failureCode: "not_installed"`) and
 * indistinguishable in a status code. Reporting a plugin that was never there
 * as a failure is how an uninstall command ends up looking broken on a machine
 * that is already clean.
 */
function pluginOutcome(result: RunResult): "ok" | "absent" | "failed" {
  const parsed = jsonFrom(result);
  if (isRecord(parsed)) {
    const outcome = typeof parsed.outcome === "string" ? parsed.outcome : undefined;
    const code = typeof parsed.failureCode === "string" ? parsed.failureCode : undefined;
    if (outcome === "ok" && result.code === 0) return "ok";
    if (code === "not_installed" || code === "not_configured") return "absent";
    if (outcome === "failed") return "failed";
  }
  // No JSON: an older CLI without `--json`. Fall back to the exit code, which
  // is all there is.
  return result.code === 0 ? "ok" : "failed";
}

/** Whether the plugin still has stored option values that can be read back. */
export function storedConfigRemains(bin: string, id: string): boolean {
  const listed = run(bin, ["plugin", "configure", id], { timeoutMs: 30_000 });
  // A plugin it no longer knows about is not a leftover; it is a plugin it no
  // longer knows about.
  if (listed.code !== 0) return false;
  // Its report marks each option "set" or "not set" — and "not set" must not
  // match, so the test is anchored on the closing bracket.
  return /\(\s*set\s*\)|,\s*set\s*\)/.test(`${listed.stdout}\n${listed.stderr}`);
}

/** Every installed plugin id that came from `marketplace`. */
export function pluginsFrom(bin: string, marketplace: string): string[] | undefined {
  const listed = run(bin, ["plugin", "list", "--json"], { timeoutMs: 30_000 });
  const parsed = jsonFrom(listed);
  if (
    listed.code !== 0 ||
    !Array.isArray(parsed) ||
    !parsed.every((entry) => isRecord(entry) && typeof entry.id === "string")
  )
    return undefined;
  return parsed.flatMap((entry) =>
    isRecord(entry) &&
    typeof entry.id === "string" &&
    entry.id.endsWith(`@${marketplace}`)
      ? [entry.id]
      : [],
  );
}

/**
 * Remove the marketplace, once nothing is installed from it.
 *
 * Guarded twice, because `marketplace remove` is the most destructive command
 * this package can run: it uninstalls every plugin from that marketplace and
 * deletes their stored options. So it happens only when the registration is
 * **ours** and when **nothing else** is installed from it — and an unreadable
 * plugin list is a reason not to, not a reason to guess.
 */
export function removeMarketplace(
  bin: string,
  dryRun: boolean,
): { status: Removal["status"]; detail: string } {
  if (!available(bin)) {
    return { status: "absent", detail: `\`${bin}\` is not on PATH` };
  }
  const state = findMarketplace(bin, MARKETPLACE);
  if (!state) return { status: "failed", detail: "could not read the marketplace list" };
  if (state.kind === "absent") {
    return { status: "absent", detail: `marketplace ${MARKETPLACE} is not registered` };
  }
  if (state.kind === "foreign") {
    return {
      status: "kept",
      detail: `marketplace ${MARKETPLACE} points at ${state.where ?? "somewhere else"}, which is not a Brain source — left alone`,
    };
  }

  const remaining = pluginsFrom(bin, MARKETPLACE);
  if (remaining === undefined) {
    return {
      status: "failed",
      detail: `could not read the plugin list, so marketplace ${MARKETPLACE} was left alone`,
    };
  }
  if (remaining.length > 0) {
    return {
      status: "kept",
      detail: `marketplace ${MARKETPLACE} still has ${remaining.join(", ")} — removing it would uninstall ${remaining.length === 1 ? "it" : "them"} too`,
    };
  }
  if (dryRun) {
    return { status: "would", detail: `would remove marketplace ${MARKETPLACE}` };
  }

  const result = run(bin, ["plugin", "marketplace", "remove", MARKETPLACE, "--json"], {
    timeoutMs: 60_000,
  });
  switch (pluginOutcome(result)) {
    case "ok":
      return { status: "removed", detail: `marketplace ${MARKETPLACE}` };
    case "absent":
      return { status: "absent", detail: `marketplace ${MARKETPLACE} is not registered` };
    case "failed":
      return { status: "failed", detail: reasonFrom(result) };
  }
}

export { SERVER_PACKAGE as serverPackage };
