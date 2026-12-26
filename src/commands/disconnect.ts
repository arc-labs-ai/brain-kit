import { existsSync, rmSync } from "node:fs";
import {
  backupPath,
  installedKey,
  removeInstructions,
  removeMarketplace,
  resolveClients,
  uninstall,
} from "../clients/index.js";
import {
  type Artifact,
  InstallOwnership,
  type Installation,
  artifactIdentity,
  credentialIdentity,
  identity,
  issuerOf,
  lockInstallOwnership,
} from "../clients/install-ownership.js";
import {
  MARKETPLACE,
  PLUGIN,
  marketplaceState,
  mightUseCredential,
  partialPluginPath,
  readPartialPlugin,
  serverIdentity,
  serverLocation,
  storedConfigRemains,
} from "../clients/install.js";
import { type ClientTarget, targets } from "../clients/targets.js";
import { ConnectClient } from "../connect/index.js";
import { heading, item, problem } from "../ui.js";

export type DisconnectOptions = {
  clients: string[];
  keepSkills: boolean;
  dryRun: boolean;
  apiKey: string | undefined;
  backendUrl: string | undefined;
  keepKey: boolean;
  fetch?: typeof globalThis.fetch;
};

export async function disconnect(options: DisconnectOptions): Promise<number> {
  heading("brain disconnect", "Remove the Brain installation from selected clients.");
  const chosen = resolveClients(options.clients);
  if (!Array.isArray(chosen)) {
    problem(chosen.what, chosen.remedy);
    return 1;
  }

  try {
    if (options.dryRun) {
      return await removeChosen(chosen, new InstallOwnership(), options);
    }
    const release = lockInstallOwnership();
    try {
      return await removeChosen(chosen, new InstallOwnership(), options);
    } finally {
      release();
    }
  } catch {
    problem(
      "Could not access installation ownership.",
      "Check ~/.brain before retrying.",
    );
    return 1;
  }
}

async function removeChosen(
  chosen: ClientTarget[],
  ownership: InstallOwnership,
  options: DisconnectOptions,
): Promise<number> {
  let failed = false;
  for (const target of chosen) {
    const entry = ownership.get(target.id);
    try {
      const partial = target.writer.kind === "plugin" ? readPartialPlugin() : undefined;
      if (partial) {
        const server = serverIdentity(target);
        if (
          partial.location !== serverLocation(target) ||
          (server !== undefined && server !== partial.server && server !== entry?.server)
        ) {
          item(
            "warn",
            target.label,
            "The partial installation changed. Preserved the installation.",
          );
          continue;
        }
        if (server !== undefined && server !== entry?.server) {
          removeManagedServer(target, options.dryRun);
        }
        if (entry) await removeInstallation(target, entry, ownership, options);
        else checkPluginOptionsRemoved(target, options.dryRun);
        const removedMarketplace =
          partial.marketplace === null ||
          removeArtifact(
            target,
            {
              kind: "marketplace",
              path: partial.location,
              identity: partial.marketplace,
            },
            options.dryRun,
          );
        if (removedMarketplace && !options.dryRun) rmSync(partialPluginPath());
      } else if (entry) {
        await removeInstallation(target, entry, ownership, options);
      } else if (options.clients.length) {
        item("skip", target.label, "No managed installation recorded.");
      }
    } catch (error) {
      failed = true;
      item(
        "fail",
        target.label,
        error instanceof RemovalError
          ? error.message
          : "Could not verify or remove the installation. Run disconnect again.",
      );
    }
  }
  return failed ? 1 : 0;
}

class RemovalError extends Error {}

async function removeInstallation(
  target: ClientTarget,
  installation: Installation,
  ownership: InstallOwnership,
  options: DisconnectOptions,
): Promise<void> {
  let entry = installation;
  if (entry.location !== serverLocation(target)) {
    item(
      "warn",
      target.label,
      "The install location changed. Preserved the installation.",
    );
    return;
  }
  const server = serverIdentity(target);
  if (server !== undefined && server !== entry.server) {
    item("warn", target.label, "The MCP entry changed. Preserved the installation.");
    return;
  }

  // Keep the credential in its config until revocation has been acknowledged.
  if (server !== undefined && !entry.revoked) {
    const key = revocableKey(target, entry, ownership, options);
    if (key && !options.dryRun) {
      try {
        await new ConnectClient({
          backendUrl: entry.issuer,
          fetch: options.fetch,
        }).revokeOwnKey(key);
      } catch {
        throw new RemovalError(
          "Credential revocation failed. The installation is available for retry.",
        );
      }
      entry = { ...entry, revoked: true };
      ownership.save(entry);
    }
    item(
      key && !options.dryRun ? "ok" : "skip",
      "key",
      key
        ? options.dryRun
          ? "Would revoke the handoff credential."
          : "Handoff credential revoked."
        : "Credential preserved.",
    );
  }

  if (server !== undefined) {
    if (serverIdentity(target) !== entry.server)
      throw new RemovalError("The MCP entry changed during disconnect.");
    removeManagedServer(target, options.dryRun);
  }
  checkPluginOptionsRemoved(target, options.dryRun);

  const retained: Artifact[] = [];
  for (const artifact of entry.artifacts) {
    if (
      options.keepSkills &&
      (artifact.kind === "skill" || artifact.kind === "archive")
    ) {
      retained.push(artifact);
      continue;
    }
    if (
      ownership
        .others(target.id)
        .some((other) =>
          other.artifacts.some(
            ({ kind, path }) => kind === artifact.kind && path === artifact.path,
          ),
        )
    )
      continue;
    if (!removeArtifact(target, artifact, options.dryRun)) retained.push(artifact);
  }
  if (!options.dryRun) {
    if (retained.length) ownership.save({ ...entry, artifacts: retained });
    else ownership.forget(target.id);
  }
  if (target.writer.kind === "json") {
    const backup = backupPath(target.writer.path);
    if (existsSync(backup)) item("skip", "backup", backup);
  }
}

function removeManagedServer(target: ClientTarget, dryRun: boolean): void {
  const removal = uninstall(target, dryRun);
  if (removal.status === "failed" || removal.status === "kept") {
    throw new RemovalError("Could not remove the MCP entry. Run disconnect again.");
  }
  if (!dryRun && serverIdentity(target) !== undefined) {
    throw new RemovalError("The MCP entry is still present. Run disconnect again.");
  }
  item(dryRun ? "skip" : "ok", target.label, removal.detail);
}

function checkPluginOptionsRemoved(target: ClientTarget, dryRun: boolean): void {
  if (
    !dryRun &&
    target.writer.kind === "plugin" &&
    storedConfigRemains(target.writer.bin, `${PLUGIN}@${MARKETPLACE}`)
  ) {
    throw new RemovalError(
      "Claude Code still reports stored Brain options. Clear the options and run disconnect again.",
    );
  }
}

function revocableKey(
  target: ClientTarget,
  entry: Installation,
  ownership: InstallOwnership,
  options: DisconnectOptions,
): string | undefined {
  if (
    options.keepKey ||
    entry.origin !== "handoff" ||
    (options.backendUrl !== undefined && issuerOf(options.backendUrl) !== entry.issuer)
  )
    return undefined;
  const location = installedKey(target);
  if (
    location.kind !== "found" ||
    (location.backendUrl !== undefined &&
      issuerOf(location.backendUrl) !== entry.issuer) ||
    (options.apiKey !== undefined && options.apiKey !== location.key) ||
    credentialIdentity(entry.issuer, location.key) !== entry.credential
  )
    return undefined;
  const key = location.key;
  if (ownership.others(target.id).some((other) => other.credential === entry.credential))
    return undefined;
  try {
    if (
      targets().some((client) => mightUseCredential(client, key, client.id === target.id))
    )
      return undefined;
  } catch {
    return undefined;
  }
  return key;
}

function removeArtifact(
  target: ClientTarget,
  artifact: Artifact,
  dryRun: boolean,
): boolean {
  if (artifact.kind === "marketplace") {
    if (target.writer.kind !== "plugin" || artifact.path !== serverLocation(target))
      return false;
    const { bin } = target.writer;
    const market = marketplaceState(bin);
    if (market.kind === "absent") return true;
    if (market.kind !== "ours" || identity(market.where) !== artifact.identity)
      return false;
    const result = removeMarketplace(bin, dryRun);
    if (result.status === "failed")
      throw new RemovalError("Could not remove the marketplace. Run disconnect again.");
    item(result.status === "removed" ? "ok" : "skip", "marketplace", result.detail);
    return result.status !== "kept";
  }
  const current = artifactIdentity(artifact.kind, artifact.path);
  if (current === undefined) return true;
  if (current !== artifact.identity) {
    item("warn", artifact.kind, `Preserved changed artifact ${artifact.path}.`);
    return false;
  }
  if (!dryRun) {
    if (artifact.kind === "instructions") {
      if (removeInstructions(artifact.path, false)?.status !== "removed") {
        throw new RemovalError(
          "Could not remove the instructions. Run disconnect again.",
        );
      }
    } else {
      rmSync(artifact.path, { recursive: artifact.kind === "skill" });
    }
  }
  item(
    dryRun ? "skip" : "ok",
    artifact.kind,
    `${dryRun ? "Would remove" : "Removed"} ${artifact.path}.`,
  );
  return true;
}
