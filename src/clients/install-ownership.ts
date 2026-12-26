import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeOwnerOnly } from "../fs/atomic.js";
import { BRAIN_INSTRUCTIONS } from "./instructions.js";

export type Artifact = {
  kind: "skill" | "instructions" | "archive" | "marketplace";
  path: string;
  identity: string;
};

export type Installation = {
  client: string;
  issuer: string;
  namespace: string;
  spaceId: string;
  credential: string;
  origin: "handoff" | "supplied";
  server: string;
  location: string;
  revoked: boolean;
  artifacts: Artifact[];
};

const stages = [
  "native configuration",
  "Claude marketplace registration",
  "Claude plugin installation",
  "Claude plugin refresh",
  "Claude workspace options",
] as const;

export type NativeIntent = {
  stage: (typeof stages)[number];
  before: string | null;
  after: string | null;
  bootstrap: string | null;
  marketplace: string | null;
};

export class InstallRecoveryError extends Error {
  constructor(stage: NativeIntent["stage"], detail: string) {
    super(`Installation recovery (${stage}): ${detail}`);
  }
}

const maxPendingBytes = 1_048_576;

type Pending = {
  installation: Omit<Installation, "server" | "artifacts">;
  native: NativeIntent;
};

type PartialInstallation = {
  stage: NativeIntent["stage"];
  server: string | null;
  marketplace: string | null;
};

const digest = (value: string | Buffer): string =>
  createHash("sha256").update(value).digest("hex");

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, canonical(child)]),
    );
  }
  return value;
}

export function identity(value: unknown): string {
  return digest(JSON.stringify(canonical(value)));
}

export function issuerOf(url: string): string {
  return new URL(url).href.replace(/\/+$/, "");
}

export function credentialIdentity(issuer: string, key: string): string {
  return identity([issuer, key]);
}

export function optionalText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function tree(path: string): string {
  const stat = lstatSync(path);
  if (stat.isFile()) return digest(readFileSync(path));
  if (!stat.isDirectory()) throw new Error("Unsupported install artifact");
  return identity(
    readdirSync(path)
      .sort()
      .map((name) => [name, tree(join(path, name))]),
  );
}

export function artifactIdentity(
  kind: Artifact["kind"],
  path: string,
): string | undefined {
  try {
    if (kind === "instructions") {
      const contents = optionalText(path);
      if (contents === undefined) return undefined;
      const start = BRAIN_INSTRUCTIONS.split("\n")[0] ?? "";
      const end = "<!-- brain:end -->";
      const index = contents.indexOf(start);
      if (index < 0) return undefined;
      const finish = contents.indexOf(end, index + start.length);
      if (finish < 0 || contents.indexOf(start, index + start.length) >= 0) {
        throw new Error("Invalid Brain instructions block");
      }
      return digest(contents.slice(index, finish + end.length));
    }
    return tree(path);
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code === "ENOENT" &&
      !lstatSync(path, { throwIfNoEntry: false })
    )
      return undefined;
    throw error;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function fingerprint(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function validArtifact(value: unknown): value is Artifact {
  return (
    record(value) &&
    ["skill", "instructions", "archive", "marketplace"].some(
      (kind) => kind === value.kind,
    ) &&
    typeof value.path === "string" &&
    value.path.length > 0 &&
    fingerprint(value.identity)
  );
}

function scopePart(value: unknown): value is string {
  return typeof value === "string" && /^[ -~]+$/.test(value) && value.trim() === value;
}

function validInstallation(value: unknown): value is Installation {
  return (
    record(value) &&
    typeof value.client === "string" &&
    typeof value.issuer === "string" &&
    /^https?:\/\//.test(value.issuer) &&
    scopePart(value.namespace) &&
    scopePart(value.spaceId) &&
    fingerprint(value.credential) &&
    (value.origin === "handoff" || value.origin === "supplied") &&
    fingerprint(value.server) &&
    typeof value.location === "string" &&
    typeof value.revoked === "boolean" &&
    Array.isArray(value.artifacts) &&
    value.artifacts.every(validArtifact)
  );
}

export class InstallOwnershipBusy extends Error {}

export function lockInstallOwnership(): () => void {
  const directory = join(homedir(), ".brain");
  mkdirSync(directory, { recursive: true, mode: 0o700 });

  // All writers lock the same inode. Closing the last descriptor releases it,
  // including when the writer is killed. The lock file stays in place.
  const fd = openSync(
    join(directory, "install-ownership.lock"),
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600,
  );
  try {
    if (!fstatSync(fd).isFile()) throw new Error("Ownership lock is not a regular file");
    const mac = process.platform === "darwin";
    const result = spawnSync(
      mac ? "/usr/bin/perl" : "/usr/bin/flock",
      mac
        ? [
            "-MFcntl=:flock",
            "-MErrno=EWOULDBLOCK",
            "-e",
            'open(my $lock, "+<&=STDIN") or exit 1; exit 0 if flock($lock, LOCK_EX | LOCK_NB); exit($! == EWOULDBLOCK ? 75 : 1);',
          ]
        : ["-x", "-n", "-E", "75", "0"],
      { stdio: [fd, "ignore", "pipe"], timeout: 5_000 },
    );
    if (result.error) throw result.error;
    if (result.status === 75) throw new InstallOwnershipBusy();
    if (result.status !== 0) throw new Error("Could not lock installation ownership");
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  return () => closeSync(fd);
}

export class InstallOwnership {
  readonly #path = join(homedir(), ".brain", "install-ownership.json");
  #entries: Installation[];

  constructor() {
    const file = lstatSync(this.#path, { throwIfNoEntry: false });
    if (file && !file.isFile()) throw new Error("Ownership path is not a regular file");
    const contents = optionalText(this.#path);
    const entries: unknown = contents === undefined ? [] : JSON.parse(contents);
    if (
      !Array.isArray(entries) ||
      !entries.every(validInstallation) ||
      new Set(entries.map((entry) => entry.client)).size !== entries.length
    ) {
      throw new Error("Invalid installation ownership");
    }
    this.#entries = entries;
  }

  get(client: string): Installation | undefined {
    return this.#entries.find((entry) => entry.client === client);
  }

  others(client: string): Installation[] {
    return this.#entries.filter((entry) => entry.client !== client);
  }

  prepare(): void {
    this.#publish(this.#entries);
  }

  save(entry: Installation): void {
    const entries = [...this.others(entry.client), entry];
    const supplied = entries.some(
      (candidate) =>
        candidate.credential === entry.credential && candidate.origin === "supplied",
    );
    this.#publish(
      supplied
        ? entries.map((candidate) =>
            candidate.credential === entry.credential
              ? { ...candidate, origin: "supplied" }
              : candidate,
          )
        : entries,
    );
  }

  begin(installation: Pending["installation"], native: NativeIntent): void {
    const pending: Pending = { installation, native };
    const contents = `${JSON.stringify(pending)}\n`;
    if (Buffer.byteLength(contents) > maxPendingBytes)
      throw new Error("Pending installation exceeds its size limit");
    writeOwnerOnly(this.#pendingPath(installation.client), contents);
  }

  recover(
    client: string,
    location: string,
    observe: (native: NativeIntent) => {
      server: string | null;
      bootstrap?: string;
      marketplace?: string | null;
    },
    dryRun = false,
  ): { installation?: Installation; partial?: PartialInstallation; completed?: true } {
    const path = this.#pendingPath(client);
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (!file) return { installation: this.get(client) };
    if (!file.isFile() || file.size > maxPendingBytes) {
      throw new Error("Invalid pending installation file");
    }
    const pending: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (
      !record(pending) ||
      !record(pending.installation) ||
      !validInstallation({
        ...pending.installation,
        server: "0".repeat(64),
        artifacts: [],
      }) ||
      pending.installation.client !== client ||
      !record(pending.native) ||
      !stages.includes(pending.native.stage as NativeIntent["stage"]) ||
      ![
        pending.native.before,
        pending.native.after,
        pending.native.bootstrap,
        pending.native.marketplace,
      ].every((value) => value === null || fingerprint(value))
    ) {
      throw new Error("Invalid pending installation");
    }
    const { native, installation } = pending as Pending;
    const mismatch = (detail: string) => new InstallRecoveryError(native.stage, detail);
    if (installation.location !== location) {
      throw mismatch("The install profile changed. Preserved the installation.");
    }
    let observed: ReturnType<typeof observe>;
    try {
      observed = observe(native);
    } catch {
      throw mismatch("Could not verify the native state. Preserved the installation.");
    }
    const { server, bootstrap, marketplace } = observed;
    if (
      native.marketplace !== null &&
      marketplace !== null &&
      marketplace !== native.marketplace
    ) {
      throw mismatch("The marketplace changed. Preserved the installation.");
    }
    const current = this.get(client);
    if (server !== null && server === native.after) {
      const artifacts = [...(current?.artifacts ?? [])];
      if (
        native.marketplace !== null &&
        marketplace === native.marketplace &&
        !artifacts.some(
          (artifact) => artifact.kind === "marketplace" && artifact.path === location,
        )
      ) {
        artifacts.push({ kind: "marketplace", path: location, identity: marketplace });
      }
      const completed = { ...installation, server, artifacts };
      if (dryRun) return { installation: completed, completed: true };
      try {
        this.save(completed);
        this.clearPending(client);
      } catch {
        throw mismatch(
          "Could not publish recovered ownership. Retry the installation operation.",
        );
      }
      return { installation: this.get(client), completed: true };
    }
    if (
      server !== native.before &&
      !(native.bootstrap !== null && bootstrap === native.bootstrap) &&
      !(server === null && native.stage.startsWith("Claude "))
    ) {
      throw mismatch("The native entry changed. Preserved the installation.");
    }
    const managedMarketplace =
      marketplace === native.marketplace ? native.marketplace : null;
    if (server !== (current?.server ?? null) || managedMarketplace !== null) {
      return {
        installation: current,
        partial: { stage: native.stage, server, marketplace: managedMarketplace },
      };
    }
    if (!dryRun) {
      try {
        this.clearPending(client);
      } catch {
        throw mismatch(
          "Could not clear pending ownership. Retry the installation operation.",
        );
      }
    }
    return { installation: current };
  }

  clearPending(client: string): void {
    rmSync(this.#pendingPath(client));
  }

  #pendingPath(client: string): string {
    if (!/^[a-z0-9-]+$/.test(client)) throw new Error("Invalid client identity");
    return join(homedir(), ".brain", `pending-${client}-install.json`);
  }

  recordArtifact(
    kind: Artifact["kind"],
    path: string,
    clients: string[],
    created: boolean,
  ): void {
    const owns = (entry: Installation) =>
      entry.artifacts.some(
        (artifact) => artifact.kind === kind && artifact.path === path,
      );
    if (!created && !this.#entries.some(owns)) return;
    const fingerprint = artifactIdentity(kind, path);
    if (fingerprint === undefined) throw new Error("Missing installed artifact");
    this.#publish(
      this.#entries.map((entry) => {
        if (!clients.includes(entry.client) && !owns(entry)) return entry;
        return {
          ...entry,
          artifacts: [
            ...entry.artifacts.filter(
              (artifact) => artifact.kind !== kind || artifact.path !== path,
            ),
            { kind, path, identity: fingerprint },
          ],
        };
      }),
    );
  }

  forget(client: string): void {
    this.#publish(this.others(client));
  }

  #publish(entries: Installation[]): void {
    writeOwnerOnly(this.#path, `${JSON.stringify(entries)}\n`);
    this.#entries = entries;
  }
}
