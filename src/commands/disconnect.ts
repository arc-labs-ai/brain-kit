/**
 * `brain disconnect` — take Brain off this machine.
 *
 * ## Why a command, rather than a paragraph in the README
 *
 * `connect` writes to six places: an MCP server in three JSON config files, an
 * entry in Codex's TOML, a Claude Code plugin with a credential in the OS
 * keychain, and a directory of skills under `~/.agents/skills`. Nobody is
 * going to find all six by hand, and the two that matter most are the two
 * least likely to be found: the key in the keychain, and the skills, which sit
 * in a shared directory that has nothing to do with Brain.
 *
 * A tool that can put a credential on a machine and cannot take it off is
 * asking for trust it has not earned.
 *
 * ## The rule this command is built around
 *
 * **Remove only what we can show we wrote.** Every config it touches belongs
 * to the user and holds their other servers; the skills directory is shared
 * with every other agent tool on the machine. So each removal is gated on
 * evidence of ownership — a Brain key on the server entry, our marker file
 * beside the skill, our source on the marketplace — and anything unproven is
 * reported and left exactly where it is. A `disconnect` that deletes
 * somebody's unrelated `brain` server is worse than one that leaves ours
 * behind, because the second is visible and the first is not.
 *
 * ## The key is revoked first
 *
 * The key this machine was granted is revoked through the API before anything
 * local is touched, authenticated by the key itself. Local cleanup removes the
 * only copies of the key, so a revocation that failed after cleanup could not
 * be retried from here. When the revocation fails, nothing is removed and the
 * command can simply be run again. `--keep-key` skips it and leaves the key
 * working.
 *
 * ## What it deliberately does not do
 *
 * - **It does not delete the backups.** `connect` copies a config aside before
 *   its first write; those copies are the user's own configuration from before
 *   Brain existed, and deleting them is the one step here that cannot be
 *   undone. They are named instead.
 */

import { existsSync } from "node:fs";
import {
  type ClientTarget,
  MARKETPLACE,
  type Removal,
  SERVER_NAME,
  allInstructionFiles,
  allSkillDirs,
  backupPath,
  detect,
  installedKey,
  knownIds,
  removeInstructions,
  removeMarketplace,
  removeSkillArchives,
  removeSkills,
  resolveClients,
  skillArchivesDir,
  uninstall,
} from "../clients/index.js";
import { ConnectClient, ConnectError } from "../connect/index.js";
import {
  type Mark,
  dim,
  field,
  heading,
  item,
  mask,
  nextSteps,
  problem,
  say,
} from "../ui.js";

export type DisconnectOptions = {
  /** Restrict to these client ids. Empty means every detected client. */
  clients: string[];
  /** Leave the shared skills in place and remove only the servers. */
  keepSkills: boolean;
  dryRun: boolean;
  /** The key to revoke. Unset means the key found in this machine's configs. */
  apiKey: string | undefined;
  /** The Brain that issued the key. Unset means the one a config names. */
  backendUrl: string | undefined;
  /** Leave the key working and only remove the local configuration. */
  keepKey: boolean;
  /** Overridable for tests; defaults to global `fetch`. */
  fetch?: typeof globalThis.fetch;
};

/** Run the command. Returns a process exit code. */
export async function disconnect(options: DisconnectOptions): Promise<number> {
  heading(
    "brain disconnect",
    "Remove Brain from this machine — the servers, the plugin and the skills.",
  );

  const chosen = resolveClients(options.clients);
  if (!Array.isArray(chosen)) {
    problem(chosen.what, chosen.remedy);
    return 1;
  }

  // Every named client is visited; an unnamed run visits the ones that are
  // actually here. Deliberately NOT gated on `detect` for a named client: a
  // client somebody has since uninstalled can still have our server in a
  // config file it left behind, and that file is exactly what this command is
  // for.
  const explicit = options.clients.length > 0;
  const present = chosen.filter((t) => (explicit ? true : detect(t)));

  say();
  field("server", `"${SERVER_NAME}"`);
  field(
    "clients",
    present.length > 0 ? present.map((t) => t.label).join(", ") : dim("none found"),
  );

  if (present.length === 0) {
    problem(
      "No supported agent client found on this machine.",
      `Nothing to remove. Name one anyway with --client ${knownIds().join("|")}`,
    );
    return 1;
  }

  const revocation = await revokeKeys(options, present);
  if (revocation.kind === "refused") return 1;

  say();
  say(`  ${dim(options.dryRun ? "would remove" : "removed")}`);
  const removals: Removal[] = present.map((t) => uninstall(t, options.dryRun));
  for (const removal of removals) {
    item(markOf(removal.status), removal.client.label, removal.detail);
  }

  // The marketplace, after the plugin that came from it. Left alone unless it
  // is ours and empty — see `removeMarketplace`, where the guard is.
  const claudeCode = present.find((t) => t.writer.kind === "plugin");
  const marketplace =
    claudeCode?.writer.kind === "plugin"
      ? removeMarketplace(claudeCode.writer.bin, options.dryRun)
      : undefined;
  if (marketplace) {
    item(markOf(marketplace.status), `marketplace: ${MARKETPLACE}`, marketplace.detail);
  }

  // Every directory any client reads, not only the ones the clients present
  // here read: a client that has since been uninstalled still left our skills
  // in its directory, and a cleanup that misses them reports a clean machine.
  // Only the copies carrying our marker are touched.
  const dirs = allSkillDirs();
  const where = dirs.join(" and ");
  const skills = options.keepSkills
    ? []
    : [
        ...removeSkills(options.dryRun, dirs),
        ...removeSkillArchives(options.dryRun, skillArchivesDir()),
      ];
  if (options.keepSkills) {
    item("skip", "skills", `left in ${where} — --keep-skills`);
  } else if (skills.length === 0) {
    item("skip", "skills", `none of ours in ${where}`);
  } else {
    for (const skill of skills) {
      item(
        skill.status === "failed" ? "fail" : skill.status === "skipped" ? "skip" : "ok",
        `skill: ${skill.name}`,
        skill.detail,
      );
    }
  }

  for (const file of allInstructionFiles()) {
    const removed = removeInstructions(file, options.dryRun);
    if (!removed) continue;
    item(
      removed.status === "failed" ? "fail" : removed.status === "skipped" ? "skip" : "ok",
      "instructions",
      removed.detail,
    );
  }

  if (options.dryRun) {
    nextSteps("dry run", ["Nothing was changed. Drop --dry-run to apply the above."]);
    return 0;
  }

  const failed = removals.filter((r) => r.status === "failed");
  const kept = removals.filter((r) => r.status === "kept");
  const removed = removals.filter((r) => r.status === "removed");

  const steps: string[] = [];
  if (removed.length > 0) {
    // Same reason as on the way in: a client reads its MCP servers at start-up,
    // so one that is still running still has Brain's tools loaded.
    steps.push(`Restart ${removed.map((r) => r.client.label).join(" and ")}.`);
    steps.push("");
  }

  if (revocation.kind === "revoked") {
    steps.push("This machine's API key is revoked; it no longer works anywhere.");
  } else {
    // Said plainly, because a user who runs `disconnect` to revoke their key
    // and is not told this walks away believing they have.
    steps.push(
      "Your API key still works — removing it from this machine does not retire it.",
      dim("  Revoke it in the dashboard if this machine should no longer have access."),
    );
  }

  const leftovers = backupsFor(present);
  if (leftovers.length > 0) {
    steps.push(
      "",
      `${leftovers.length === 1 ? "A copy" : "Copies"} of your config from before Brain touched it ${leftovers.length === 1 ? "is" : "are"} kept, in case a merge went wrong:`,
      ...leftovers.map((path) => dim(`  ${path}`)),
      dim("  Delete them whenever you like; nothing reads them."),
    );
  }
  nextSteps("next", steps);

  if (kept.length > 0) {
    problem(
      `${kept.length} ${kept.length === 1 ? "entry was" : "entries were"} left alone because ${kept.length === 1 ? "it is" : "they are"} not ours.`,
      "The lines marked – above say where. Remove them by hand if you want them gone.",
    );
  }
  if (failed.length > 0) {
    problem(
      `${failed.length} of ${removals.length} clients could not be cleaned up.`,
      "The lines marked ✗ above say what went wrong.",
    );
    return 1;
  }
  return 0;
}

/** What happened to this machine's key before the local cleanup. */
type Revocation =
  | { kind: "revoked" }
  /** Nothing was revoked: no key found, `--keep-key`, or a dry run. */
  | { kind: "kept" }
  /** The key could not be revoked; nothing local may be removed. */
  | { kind: "refused" };

/**
 * Revoke every Brain key this machine's clients hold, before any of them is
 * removed. The key authenticates its own revocation. A client whose key cannot
 * be read refuses the run unless another key was found or one was supplied,
 * because removing it would leave a working key nobody can find again.
 */
async function revokeKeys(
  options: DisconnectOptions,
  present: ClientTarget[],
): Promise<Revocation> {
  if (options.keepKey) {
    say();
    item("skip", "key", "left working — --keep-key");
    return { kind: "kept" };
  }
  const found = installedKeys(present);
  const keys = options.apiKey ? [options.apiKey] : found.keys;
  if (keys.length === 0 && found.unreadable.length === 0) {
    say();
    item("skip", "key", `no Brain key in ${present.map((t) => t.label).join(", ")}`);
    return { kind: "kept" };
  }
  if (keys.length === 0) {
    say();
    for (const { client, reason } of found.unreadable) {
      item("fail", "key", `${client.label} ${reason}`);
    }
    problem(
      "This machine's Brain key could not be read, so it cannot be revoked.",
      `Pipe it in with --key-stdin (or set BRAIN_MCP_API_KEY), or revoke it in the dashboard and run again with --keep-key. ${options.dryRun ? "A real run would remove nothing." : "Nothing was removed."}`,
    );
    return options.dryRun ? { kind: "kept" } : { kind: "refused" };
  }
  const backendUrl = options.backendUrl ?? found.backendUrl;
  if (backendUrl === undefined) {
    problem(
      "Could not tell which Brain issued this machine's key, so it cannot be revoked.",
      "Run again with --local for the local stack or --backend <url>, or with --keep-key to leave the key working. Nothing was removed.",
    );
    return { kind: "refused" };
  }

  say();
  field("backend", backendUrl);
  if (options.dryRun) {
    for (const key of keys) item("skip", "key", `would revoke ${mask(key)}`);
    return { kind: "kept" };
  }

  const client = new ConnectClient({ backendUrl, fetch: options.fetch });
  for (const key of keys) {
    try {
      await client.revokeOwnKey(key);
    } catch (err) {
      item("fail", "key", `${mask(key)} was not revoked`);
      problem(
        err instanceof Error ? err.message : String(err),
        `${revokeRemedy(err)} Nothing was removed.`,
      );
      return { kind: "refused" };
    }
    item("ok", "key", `${mask(key)} revoked`);
  }
  if (!options.apiKey) {
    for (const { client: target, reason } of found.unreadable) {
      item(
        "warn",
        "key",
        `${target.label} ${reason} — if its key is a different one, revoke it in the dashboard`,
      );
    }
  }
  return { kind: "revoked" };
}

/** What to do when a revocation fails, by what kind of failure it was. */
function revokeRemedy(err: unknown): string {
  if (!(err instanceof ConnectError)) return "Run disconnect again.";
  switch (err.kind) {
    case "unauthorized":
      return "Name the Brain that issued it with --backend <url>, or run again with --keep-key.";
    case "forbidden":
      return "This key was not issued to this machine by connect. Revoke it in the dashboard, then run again with --keep-key.";
    case "unsupported":
      return "Revoke it in the dashboard, then run again with --keep-key.";
    default:
      return "Run disconnect again.";
  }
}

/**
 * The Brain keys these clients hold, the backend a config names, and the
 * clients whose key exists but cannot be read from here.
 */
function installedKeys(clients: ClientTarget[]): {
  keys: string[];
  backendUrl: string | undefined;
  unreadable: { client: ClientTarget; reason: string }[];
} {
  const keys = new Set<string>();
  let backendUrl: string | undefined;
  const unreadable: { client: ClientTarget; reason: string }[] = [];
  for (const client of clients) {
    const location = installedKey(client);
    if (location.kind === "unreadable") {
      unreadable.push({ client, reason: location.reason });
    } else if (location.kind === "found") {
      keys.add(location.key);
      backendUrl ??= location.backendUrl;
    }
  }
  return { keys: [...keys], backendUrl, unreadable };
}

/** A removal's mark. */
function markOf(status: Removal["status"]): Mark {
  switch (status) {
    case "removed":
      return "ok";
    case "would":
    case "absent":
      return "skip";
    case "kept":
      // A warning and not a tick: something of ours may still be there, and
      // the whole point of this command is that nothing is.
      return "warn";
    case "failed":
      return "fail";
  }
}

/**
 * The backup files `connect` left beside the configs it edited.
 *
 * Named rather than deleted. They hold the user's own configuration, which may
 * include credentials for their other servers, and they are the only way back
 * from a merge that went wrong months ago — so the last act of a cleanup
 * command is not to throw them away.
 */
function backupsFor(clients: ClientTarget[]): string[] {
  const found: string[] = [];
  for (const client of clients) {
    if (client.writer.kind !== "json") continue;
    const backup = backupPath(client.writer.path);
    if (existsSync(backup)) found.push(backup);
  }
  return found;
}
