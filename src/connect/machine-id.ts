import { randomUUID } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { writeOwnerOnly } from "../fs/atomic.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Config = Record<string, unknown>;

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException | undefined)?.code ?? "unknown error";
}

function readConfig(path: string): Config | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }

  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      return value as Config;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return {};
}

function validId(config: Config | undefined): string | undefined {
  const id = config?.machine_id;
  return typeof id === "string" && UUID.test(id) ? id : undefined;
}

function serialize(config: Config): string {
  return `${JSON.stringify(config)}\n`;
}

function removeElection(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
}

function repair(path: string, election: string, initial: Config): string {
  let config = initial;
  for (;;) {
    writeOwnerOnly(
      election,
      serialize({ ...config, machine_id: randomUUID() }),
      "create",
    );
    const elected = readConfig(election);
    config = readConfig(path) ?? {};
    if (validId(config)) break;

    if (!elected) continue;
    if (!validId(elected)) {
      removeElection(election);
      continue;
    }

    writeOwnerOnly(path, serialize(elected), "replace");
    break;
  }

  removeElection(election);
  return requireId(readConfig(path));
}

function requireId(config: Config | undefined): string {
  const id = validId(config);
  if (id) return id;
  throw Object.assign(new Error("Machine ID was not published"), {
    code: config ? "EINVAL" : "ENOENT",
  });
}

/** Return this home directory's UUID, with no filesystem writes on a dry run. */
export function machineIdFor(home: string, dryRun: boolean): string {
  const path = join(home, ".brain", "cli-config.json");
  const election = `${path}.repair`;

  try {
    let config = readConfig(path);
    if (dryRun) return validId(config) ?? randomUUID();

    if (!config) {
      writeOwnerOnly(path, serialize({ machine_id: randomUUID() }), "create");
      config = readConfig(path);
      if (!config) return requireId(config);
    }

    const id = validId(config);
    if (id) {
      removeElection(election);
      return id;
    }
    return repair(path, election, config);
  } catch (cause) {
    throw new Error(`Could not save machine ID at ${path} (${errorCode(cause)})`, {
      cause,
    });
  }
}
