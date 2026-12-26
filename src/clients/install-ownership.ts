import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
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
  credential: string;
  origin: "handoff" | "supplied";
  server: string;
  location: string;
  revoked: boolean;
  artifacts: Artifact[];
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

function validInstallation(value: unknown): value is Installation {
  return (
    record(value) &&
    typeof value.client === "string" &&
    typeof value.issuer === "string" &&
    /^https?:\/\//.test(value.issuer) &&
    fingerprint(value.credential) &&
    (value.origin === "handoff" || value.origin === "supplied") &&
    fingerprint(value.server) &&
    typeof value.location === "string" &&
    typeof value.revoked === "boolean" &&
    Array.isArray(value.artifacts) &&
    value.artifacts.every(validArtifact)
  );
}

export function lockInstallOwnership(): () => void {
  const path = join(homedir(), ".brain", "install-ownership.lock");
  if (!writeOwnerOnly(path, `${process.pid}\n`, "create")) {
    throw new Error("Another installation operation holds the ownership lock.");
  }
  return () => unlinkSync(path);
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
