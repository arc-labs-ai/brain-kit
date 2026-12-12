/**
 * Detecting and configuring each client.
 */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { codexConfigPath, probeCodex, writeCodexConfig } from "./codex-config.js";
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
const KEY_PREFIX = "brain_";

/** The Claude Code marketplace and plugin this installs. */
export const MARKETPLACE = "arc-labs";
export const MARKETPLACE_SOURCE = "arc-labs-ai/brain-kit";

/**
 * This package's own checkout, or `undefined` when it cannot be established.
 *
 * A marketplace added from a FOLDER reports an absolute path, which never
 * equals `owner/repo` — so a developer working on brain-kit saw their own
 * checkout reported as a stranger's marketplace and the install refused. The
 * path they were refused over was this very package. Walks up from the
 * compiled file looking for our own `package.json` rather than counting `..`
 * segments, which is a different number in `src/` and in `dist/`.
 */
function ownCheckout(): string | undefined {
  try {
    let dir = dirname(fileURLToPath(import.meta.url));
    for (let up = 0; up < 6; up++) {
      const manifest = join(dir, "package.json");
      if (existsSync(manifest)) {
        const name = (JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown })
          .name;
        if (name === "@brain-db/cli") return realpathSync(dir);
      }
      const parent = resolve(dir, "..");
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // Unreadable manifest, a symlink that does not resolve, a bundled build
    // with no package.json beside it. Not knowing is the safe answer: the
    // caller then treats a folder marketplace as foreign, which refuses
    // rather than removes.
  }
  return undefined;
}

/** Whether a marketplace path is this same checkout, by identity not prefix. */
function isOwnCheckout(where: string): boolean {
  const own = ownCheckout();
  if (!own) return false;
  try {
    return realpathSync(where) === own;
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
): Outcome {
  return install(
    target,
    target.id === "claude-desktop" && spec.transport === "http"
      ? stdioForRemote(spec)
      : spec,
    dryRun,
  );
}

/** Configure `target` for `spec`. */
export function install(
  target: ClientTarget,
  spec: ServerSpec,
  dryRun: boolean,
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
          ? `plugin ${PLUGIN}@${MARKETPLACE}`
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
      return viaPlugin(target, writer.bin, spec);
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

/**
 * Install the Claude Code plugin, which carries the MCP server AND the skill,
 * and put the credential in the OS keychain.
 *
 * Three steps, and each one has a reason it is not simpler:
 *
 * 1. **Remove our own shadowing server first.** A user-scoped MCP server
 *    shadows a plugin's server of the same name, so an older install of
 *    `@brain-db/mcp init` leaves the plugin healthy-looking and inert. Only a
 *    server that matches OUR signature is removed — a `brain` server someone
 *    else wrote is theirs, and is reported rather than deleted.
 * 2. **Point the marketplace at the right source.** If one is already
 *    registered under this name from somewhere else, it is replaced; adding
 *    over an existing name is an error, and leaving a stale source installs a
 *    stale plugin.
 * 3. **`--config` for the credential**, which stores a `sensitive` value the
 *    way the interactive flow does: in the keychain, not in a file.
 */
function viaPlugin(target: ClientTarget, bin: string, spec: ServerSpec): Outcome {
  if (!available(bin)) {
    return {
      client: target,
      status: "failed",
      detail: `\`${bin}\` is not on PATH. Install Claude Code, or skip it with --client.`,
    };
  }

  const shadow = clearShadowingServer(bin, spec.name, spec);
  if (shadow === "foreign") {
    return {
      client: target,
      status: "failed",
      detail: `a server called "${spec.name}" already exists here and is not one of ours — it would shadow the plugin. Remove or rename it, then run connect again.`,
    };
  }

  const marketplace = ensureMarketplace(bin);
  if (marketplace) return { client: target, status: "failed", detail: marketplace };

  const id = `${PLUGIN}@${MARKETPLACE}`;

  // Install carries NO secret on its command line. A required option left
  // unset is reported and does not block the install, which is what makes the
  // two-step possible.
  const installed = run(bin, ["plugin", "install", id, "--json"]);
  if (installed.code !== 0) {
    return {
      client: target,
      status: "failed",
      detail: looksUnsupported(installed)
        ? "this version of Claude Code cannot install plugins non-interactively — update it, then run connect again"
        : reasonFrom(installed),
    };
  }

  const refreshed = refreshPlugin(bin, id);
  if (refreshed.kind === "failed") {
    return { client: target, status: "failed", detail: refreshed.detail };
  }

  if (!supportsPluginSpace(bin, id)) {
    return {
      client: target,
      status: "failed",
      detail:
        "update the installed Brain plugin from the arc-labs marketplace, then run connect again",
    };
  }

  const stored = storePluginConfig(bin, id, spec);
  if (stored.status === "failed") {
    return { client: target, status: "failed", detail: stored.detail };
  }

  const notes = [stored.detail];
  if (refreshed.kind === "updated") notes.push(refreshed.detail);
  if (shadow === "removed") {
    notes.push("removed the old server that was shadowing it");
  }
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

/**
 * Bring an installed plugin to the marketplace's current version.
 *
 * `plugin install` leaves an installed plugin at the version it has, so the
 * skills and hooks it carries stay at that version until `plugin update`
 * runs. The marketplace is refreshed first, because a GitHub marketplace is a
 * clone and offers only the version it last fetched. A directory marketplace
 * refreshes from the folder. The plugin's version is the package version
 * (release-please writes both), so every release is an update here.
 */
function refreshPlugin(bin: string, id: string): Refresh {
  const fetched = run(bin, ["plugin", "marketplace", "update", MARKETPLACE], {
    timeoutMs: 120_000,
  });
  if (fetched.code !== 0) {
    return {
      kind: "failed",
      detail: fetched.timedOut
        ? `refreshing the ${MARKETPLACE} marketplace timed out — check your network, then run connect again`
        : `could not refresh the ${MARKETPLACE} marketplace: ${reasonFrom(fetched)}`,
    };
  }
  const updated = run(bin, ["plugin", "update", id, "--json"], { timeoutMs: 120_000 });
  const answer = jsonFrom(updated);
  const outcome = isRecord(answer) ? answer.updateOutcome : undefined;
  if (updated.code !== 0) {
    return {
      kind: "failed",
      detail: `could not update the installed Brain plugin: ${reasonFrom(updated)}`,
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

/**
 * Hand the plugin its credential.
 *
 * **Over stdin, not on the command line.** `--config api_key=…` works and was
 * the first implementation, but a process's arguments are readable by every
 * other process on the machine — `ps` shows them — and they land in audit logs
 * and process accounting. A credential has no business being an argv entry
 * when the tool offers a way to pipe it.
 *
 * Falls back to `--config` on a version without `--values-stdin`, because a
 * working install with a brief argv exposure beats no install at all — and it
 * says which path it took, so the trade is visible rather than silent.
 */
function storePluginConfig(
  bin: string,
  id: string,
  spec: ServerSpec,
): { status: "configured" | "failed"; detail: string } {
  const config = pluginConfig(spec);
  const values = JSON.stringify(config);
  const failureDetail =
    "could not save Brain plugin options; check the installed Claude Code version and run connect again";

  const piped = run(bin, ["plugin", "configure", id, "--values-stdin"], {
    input: `${values}\n`,
  });
  if (piped.code === 0) {
    return { status: "configured", detail: "key in your keychain" };
  }
  if (!looksUnsupported(piped)) {
    return { status: "failed", detail: failureDetail };
  }

  const viaArgs = run(bin, [
    "plugin",
    "install",
    id,
    ...Object.entries(config).flatMap(([key, value]) => ["--config", `${key}=${value}`]),
    "--json",
  ]);
  return viaArgs.code === 0
    ? {
        status: "configured",
        detail:
          "key in your keychain (passed as an argument — this Claude Code is too old to take it on stdin)",
      }
    : { status: "failed", detail: failureDetail };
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

function supportsPluginSpace(bin: string, id: string): boolean {
  const folder = activePluginFolder(bin, id);
  if (!folder) return false;

  try {
    const manifest = JSON.parse(
      readFileSync(join(folder, ".claude-plugin", "plugin.json"), "utf8"),
    );
    return (
      manifest?.userConfig?.brain_space?.type === "string" &&
      manifest?.mcpServers?.brain?.env?.CLAUDE_PLUGIN_OPTION_BRAIN_SPACE ===
        "${user_config.brain_space}"
    );
  } catch {
    return false;
  }
}

/**
 * The plugin options carry the key, backend URL and optional fixed MCP space.
 * An empty space option lets the launcher use project-folder routing.
 *
 * `brain_url` is the only endpoint the plugin knows. Its memory hooks call
 * that gateway directly, and its MCP server is brain-mcp on stdio pointed at
 * the same gateway, so the two cannot reach different Brains. The URL is the
 * backend this install was granted against; with `--local` that is
 * `http://127.0.0.1:8080`.
 */
function pluginConfig(spec: ServerSpec): Record<string, string> {
  return spec.transport === "http"
    ? { api_key: spec.apiKey, brain_url: spec.backendUrl, brain_space: spec.space ?? "" }
    : {
        api_key: spec.env.BRAIN_MCP_API_KEY ?? "",
        brain_url: spec.env.BRAIN_MCP_BACKEND_URL ?? "",
        brain_space: spec.env.BRAIN_SPACE ?? "",
      };
}

/**
 * Remove a user-scoped MCP server that would shadow the plugin.
 *
 * Returns what it found: `none`, `removed` (it was ours), or `foreign` (it was
 * not, and deleting someone else's configuration is not this tool's call).
 */
function clearShadowingServer(
  bin: string,
  name: string,
  spec: ServerSpec,
): "none" | "removed" | "foreign" {
  const listed = run(bin, ["mcp", "list", "--json"], { timeoutMs: 30_000 });
  const entry = findServer(jsonFrom(listed), name);
  if (!entry) return "none";
  if (!isOurs(entry, spec)) return "foreign";
  const removed = run(bin, ["mcp", "remove", name, "-s", "user"], {
    timeoutMs: 20_000,
  });
  return removed.code === 0 ? "removed" : "foreign";
}

/**
 * A server as another client's `--json` output describes it.
 *
 * Everything optional, because this is a shape *they* control: the point of
 * naming it is to state which fields we read, so a missing one is a narrowing
 * failure here rather than an `undefined` surfacing later as a wrong decision
 * about whether to delete somebody's configuration.
 */
type ListedServer = {
  readonly command?: string;
  readonly args?: readonly string[];
  readonly url?: string;
};

/** Either `{ "<name>": {…} }` or `{ servers: { "<name>": {…} } }`. */
type ServerListing = {
  readonly servers?: Readonly<Record<string, unknown>>;
} & Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asListedServer(value: unknown): ListedServer | undefined {
  if (!isRecord(value)) return undefined;
  const command = typeof value.command === "string" ? value.command : undefined;
  const args = Array.isArray(value.args)
    ? value.args.filter((a): a is string => typeof a === "string")
    : undefined;
  const url = typeof value.url === "string" ? value.url : undefined;
  return { command, args, url };
}

/** The named server out of a client's `--json` listing. */
function findServer(parsed: unknown, name: string): ListedServer | undefined {
  if (!isRecord(parsed)) return undefined;
  const listing = parsed as ServerListing;
  const servers = isRecord(listing.servers) ? listing.servers : listing;
  return asListedServer(servers[name]);
}

/**
 * Whether a server entry is one this tool wrote.
 *
 * Matched on the package it runs, not on its name. The name is how a collision
 * happens in the first place, so it cannot also be the evidence of ownership —
 * and getting this wrong in the permissive direction means deleting a server
 * somebody else configured.
 */
function isOurs(entry: ListedServer | undefined, spec: ServerSpec): boolean {
  if (!entry) return false;
  // A remote server is ours when it points at the endpoint we are installing.
  // Checked against the resolved spec rather than a compiled-in hostname, so a
  // developer's own deployment is recognised as theirs instead of being
  // reported as a stranger's server they have to go and delete by hand.
  if (entry.url && spec.transport === "http") {
    return entry.url.replace(/\/+$/, "") === spec.url.replace(/\/+$/, "");
  }
  const text = [entry.command ?? "", ...(entry.args ?? [])].join(" ");
  return text.includes(SERVER_PACKAGE);
}

/**
 * Make sure the marketplace is registered and points where we expect.
 *
 * Returns a failure message, or `undefined` when it is ready.
 *
 * ## Why this reads the list instead of the add's output
 *
 * The first version ran `marketplace add` and, on failure, decided whether it
 * was already registered by looking for "already" or "exists" in the output.
 * The error for a repository that does not exist is:
 *
 *     Please make sure you have the correct access rights
 *     and the repository exists.
 *
 * — which contains "exists". So a MISSING repo read as "already registered",
 * and the next step was `marketplace remove`, which uninstalls every plugin
 * from that marketplace and deletes its stored secrets. A substring match on
 * somebody else's prose decided whether to run a destructive command.
 *
 * `marketplace list --json` answers the question directly.
 */
function ensureMarketplace(bin: string): string | undefined {
  // One lookup: each call shells out to the CLI, and the refusal below needs
  // the same answer's `where`.
  const state = findMarketplace(bin, MARKETPLACE);

  if (state.kind === "ours") return undefined;

  if (state.kind === "foreign") {
    // Registered, but from somewhere else — a local checkout, or an older
    // source. Re-pointing means `marketplace remove`, which UNINSTALLS the
    // plugins from it and deletes their secrets. That is not a call to make
    // silently on somebody's behalf.
    /* NAME WHERE IT POINTS. `MarketplaceState.where` is carried for exactly
       this sentence and was then dropped from it: "somewhere else" tells the
       reader nothing they can act on, and the thing they need is the path or
       repo now holding the name. */
    const origin = state.where ? `from ${state.where}` : "from an unknown source";
    return `a marketplace called "${MARKETPLACE}" is already registered ${origin}. Re-pointing it would uninstall its plugins and delete their stored options, so it is left alone — remove it yourself (\`${bin} plugin marketplace remove ${MARKETPLACE}\`) if you want ${MARKETPLACE_SOURCE}.`;
  }

  const added = run(bin, ["plugin", "marketplace", "add", MARKETPLACE_SOURCE], {
    timeoutMs: 120_000,
  });
  if (added.code === 0) return undefined;
  if (added.timedOut) {
    return `adding the ${MARKETPLACE} marketplace timed out — check your network, or add it yourself with \`${bin} plugin marketplace add ${MARKETPLACE_SOURCE}\``;
  }
  return reasonFrom(added);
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
};

/** Whether `name` is registered, and whether it points at our source. */
function findMarketplace(bin: string, name: string): MarketplaceState {
  const listed = run(bin, ["plugin", "marketplace", "list", "--json"], {
    timeoutMs: 30_000,
  });
  const parsed = jsonFrom(listed);
  if (!Array.isArray(parsed)) {
    // Cannot tell. Treat as absent and let `add` decide — it refuses a
    // duplicate name, which is a safe failure. Guessing "foreign" here would
    // refuse to install on every machine whose CLI predates `--json`.
    return { kind: "absent", where: undefined };
  }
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
  // Only our own repository counts as ours. A local checkout reports its
  // absolute path, which never equals `owner/repo`, so a developer's own
  // marketplace reads as "foreign" — and that is the direction to be wrong in:
  // `marketplace remove` uninstalls every plugin from it and deletes their
  // stored options, so a wrong "ours" is destructive and a wrong "foreign" is
  // one line of output asking them to remove it themselves.
  if (where === MARKETPLACE_SOURCE) return { kind: "ours", where };
  /* A FOLDER MARKETPLACE POINTING AT THIS CHECKOUT IS NOT A STRANGER'S. It is
     the package currently running, so its plugin is the one we would install
     and there is nothing to re-point: `ensureMarketplace` can return clean and
     the install proceeds. Compared by resolved path identity, never by prefix
     — a sibling directory whose name merely starts the same is somebody
     else's, and the cost of a wrong "ours" is `marketplace remove`
     uninstalling their plugins. */
  if (where !== undefined && isOwnCheckout(where)) {
    return { kind: "ours", where };
  }
  return { kind: "foreign", where };
}

/** Where the Claude Code marketplace we install from currently points. */
export function marketplaceState(bin: string): MarketplaceState {
  return findMarketplace(bin, MARKETPLACE);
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
  if (!inspect(target, SERVER_NAME).configured) {
    return {
      client: target,
      status: "absent",
      detail: `no "${SERVER_NAME}" server in \`${bin} mcp list\``,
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

  const result = run(bin, ["plugin", "uninstall", id, "--json"], { timeoutMs: 60_000 });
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

  // Asked rather than assumed: whether uninstalling a plugin also drops the
  // options it had stored is Claude Code's business, and the only honest way
  // to report it is to look. When it can still be read back, it is a leftover
  // credential and worth a line; when the plugin is gone the question has no
  // answer from out here, and `disconnect` says so once at the end instead of
  // claiming either way.
  return {
    client: target,
    status: "removed",
    detail: storedConfigRemains(bin, id)
      ? `plugin ${id} removed — it still has stored options; clear them with \`${bin} plugin configure ${id}\``
      : `plugin ${id} removed`,
  };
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
    if (outcome === "ok") return "ok";
    if (code === "not_installed" || code === "not_configured") return "absent";
    if (outcome === "failed") return "failed";
  }
  // No JSON: an older CLI without `--json`. Fall back to the exit code, which
  // is all there is.
  return result.code === 0 ? "ok" : "failed";
}

/** Whether the plugin still has stored option values that can be read back. */
function storedConfigRemains(bin: string, id: string): boolean {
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
  if (!Array.isArray(parsed)) return undefined;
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
  const state = marketplaceState(bin);
  if (state.kind === "absent") {
    return { status: "absent", detail: `marketplace ${MARKETPLACE} is not registered` };
  }
  if (state.kind === "foreign") {
    return {
      status: "kept",
      detail: `marketplace ${MARKETPLACE} points at ${state.where ?? "somewhere else"}, not ${MARKETPLACE_SOURCE} — left alone`,
    };
  }

  const remaining = pluginsFrom(bin, MARKETPLACE);
  if (remaining === undefined) {
    return {
      status: "kept",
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
