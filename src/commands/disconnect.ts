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
  InstallOwnershipBusy,
  InstallRecoveryError,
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
  claudePluginSnapshot,
  marketplaceState,
  mightUseCredential,
  observeInstall,
  serverIdentity,
  serverLocation,
  storedConfigRemains,
} from "../clients/install.js";
import { type ClientTarget, targets } from "../clients/targets.js";
import { ConnectClient } from "../connect/index.js";
import { EXIT_CODE, type ExitCode } from "../exit-code.js";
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

export async function disconnect(options: DisconnectOptions): Promise<ExitCode> {
  heading("brain disconnect", "Remove the Brain installation from selected clients.");
  const chosen = resolveClients(options.clients);
  if (!Array.isArray(chosen)) {
    problem(chosen.what, chosen.remedy);
    return EXIT_CODE.FAILURE;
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
  } catch (error) {
    if (error instanceof InstallOwnershipBusy) {
      problem(
        "Another Brain installation operation is in progress.",
        "Wait for it to finish, then retry.",
      );
      return EXIT_CODE.OWNERSHIP_BUSY;
    }
    problem(
      "Could not access installation ownership.",
      "Check ~/.brain before retrying.",
    );
    return EXIT_CODE.FAILURE;
  }
}

async function removeChosen(
  chosen: ClientTarget[],
  ownership: InstallOwnership,
  options: DisconnectOptions,
): Promise<ExitCode> {
  let failed = false;
  for (const target of chosen) {
    try {
      const recovered = ownership.recover(
        target.id,
        serverLocation(target),
        (intent) => observeInstall(target, intent),
        options.dryRun,
      );
      const { installation: entry, partial } = recovered;
      if (recovered.kind === "refresh-before") {
        const snapshot = removalSnapshot(target);
        if (snapshot.server !== recovered.server) {
          throw new RemovalError(changedEntry);
        }
        const verified = { ...recovered.installation, server: recovered.server };
        if (!options.dryRun) {
          ownership.save(verified);
          ownership.clearPending(target.id);
        }
        await removeInstallation(target, verified, ownership, options, snapshot);
      } else if (partial) {
        const snapshot = removalSnapshot(target);
        const { server } = snapshot;
        if (
          (entry !== undefined && entry.location !== serverLocation(target)) ||
          (server ?? null) !== partial.server
        ) {
          throw new InstallRecoveryError(
            partial.stage,
            "The partial installation changed. Preserved the installation.",
          );
        }
        const partialOnly = server !== undefined && server !== entry?.server;
        if (partialOnly) {
          removeManagedServer(target, server, options.dryRun);
        }
        if (entry) {
          await removeInstallation(
            target,
            entry,
            ownership,
            options,
            partialOnly ? (options.dryRun ? { server: undefined } : undefined) : snapshot,
          );
        } else checkPluginOptionsRemoved(target, options.dryRun);
        const removedMarketplace =
          partial.marketplace === null ||
          removeArtifact(
            target,
            {
              kind: "marketplace",
              path: serverLocation(target),
              identity: partial.marketplace,
            },
            options.dryRun,
          );
        if (removedMarketplace && !options.dryRun) ownership.clearPending(target.id);
      } else if (entry) {
        await removeInstallation(target, entry, ownership, options);
      } else if (options.clients.length) {
        if (removalSnapshot(target).server !== undefined) {
          throw new RemovalError(
            "No ownership record for the MCP entry. Preserved the installation.",
          );
        }
        item("skip", target.label, "No managed installation recorded.");
      }
    } catch (error) {
      failed = true;
      item(
        "fail",
        target.label,
        error instanceof RemovalError || error instanceof InstallRecoveryError
          ? error.message
          : "Could not verify or remove the installation. Check ownership and client configuration, then retry.",
      );
    }
  }
  return failed ? EXIT_CODE.FAILURE : EXIT_CODE.SUCCESS;
}

class RemovalError extends Error {}

const changedEntry = "The MCP entry changed. Preserved the installation.";

async function removeInstallation(
  target: ClientTarget,
  installation: Installation,
  ownership: InstallOwnership,
  options: DisconnectOptions,
  snapshot?: ReturnType<typeof removalSnapshot>,
): Promise<void> {
  let entry = installation;
  if (entry.location !== serverLocation(target)) {
    throw new RemovalError("The install location changed. Preserved the installation.");
  }
  const { server, nativeKey } = snapshot ?? removalSnapshot(target);
  if (server !== undefined && server !== entry.server) {
    throw new RemovalError(changedEntry);
  }

  // Keep the credential in its config until revocation has been acknowledged.
  if (server !== undefined && !entry.revoked) {
    const key = revocableKey(target, entry, ownership, options, nativeKey);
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
    removeManagedServer(target, server, options.dryRun);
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

function removalSnapshot(target: ClientTarget): {
  server: string | undefined;
  nativeKey?: ReturnType<typeof installedKey>;
} {
  if (target.writer.kind !== "plugin") return { server: serverIdentity(target) };
  const snapshot = claudePluginSnapshot(target.writer.bin);
  if (snapshot.kind === "unreadable")
    throw new RemovalError(
      "Could not verify active Claude Code options. Preserved the installation.",
    );
  if (snapshot.kind === "absent") return { server: undefined };
  return {
    server: snapshot.fingerprint,
    nativeKey:
      snapshot.kind === "active"
        ? { kind: "found", key: snapshot.key, backendUrl: snapshot.backendUrl }
        : { kind: "none" },
  };
}

function removeManagedServer(
  target: ClientTarget,
  server: string,
  dryRun: boolean,
): void {
  if (removalSnapshot(target).server !== server)
    throw new RemovalError("The MCP entry changed during disconnect.");
  const removal = uninstall(target, dryRun);
  if (removal.status === "failed" || removal.status === "kept") {
    throw new RemovalError("Could not remove the MCP entry. Run disconnect again.");
  }
  if (!dryRun && removalSnapshot(target).server !== undefined) {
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
  nativeKey: ReturnType<typeof installedKey> | undefined,
): string | undefined {
  if (
    options.keepKey ||
    entry.origin !== "handoff" ||
    (options.backendUrl !== undefined && issuerOf(options.backendUrl) !== entry.issuer)
  )
    return undefined;
  const location = nativeKey ?? installedKey(target);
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
      targets().some((client) =>
        mightUseCredential(
          client,
          key,
          client.id === target.id ? entry.server : undefined,
        ),
      )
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
