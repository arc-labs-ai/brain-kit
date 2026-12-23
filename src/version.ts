/**
 * This package's version, read from the `package.json` beside the build. It
 * names the CLI in `--version` and in the `X-Brain-Client` header of every
 * gateway request. `0.0.0` when the manifest cannot be read.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function readVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const manifest = readFileSync(join(here, "..", "package.json"), "utf8");
    return (JSON.parse(manifest) as { version?: string }).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export const PACKAGE_VERSION: string = readVersion();
