/**
 * Argument parsing and command dispatch.
 *
 * Hand-rolled, and the reason is the same one that keeps this package at zero
 * runtime dependencies: `npx @brain-db/cli` downloads and starts this before it
 * can do anything useful, and an argument parser is a hundred lines of
 * something people are waiting on.
 */

import { knownIds } from "./clients/index.js";
import { DOCTOR_CLIENT_IDS } from "./clients/targets.js";
import { connect, disconnect, doctor } from "./commands/index.js";
import { machineName } from "./connect/index.js";
import { say } from "./ui.js";

export type Parsed = {
  command: "connect" | "disconnect" | "doctor" | "help" | "version";
  /** Backend selected for connect or disconnect. */
  backendUrl: string | undefined;
  mcpUrl: string | undefined;
  selfHost: boolean;
  clients: string[];
  dryRun: boolean;
  noBrowser: boolean;
  /** From `BRAIN_MCP_API_KEY`, or from stdin under `--key-stdin`; never argv. */
  apiKey: string | undefined;
  /** Read the key from stdin; `main` does, before dispatch. */
  keyFromStdin: boolean;
  namespace: string | undefined;
  /** `--machine`, else the OS's name for this machine. */
  machine: string;
  /** `disconnect` only: leave the shared skills where they are. */
  keepSkills: boolean;
  /** `disconnect` only: leave this machine's key working. */
  keepKey: boolean;
};

/** The gateway of the local development stack, chosen by `--local`. */
export const LOCAL_BACKEND = "http://127.0.0.1:8080";

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/**
 * Parse `argv` (without node and the script path).
 *
 * A bare invocation is `connect`. `connect` has no default backend: `main`
 * refuses it until `--backend <url>`, `--local` or `BRAIN_MCP_BACKEND_URL`
 * names one.
 */
export function parse(argv: string[]): Parsed {
  const parsed: Parsed = {
    command: "connect",
    backendUrl: process.env.BRAIN_MCP_BACKEND_URL,
    // Unset, not defaulted: an unset value means "use whatever the deployment
    // that issues the key says", which is the behaviour that cannot be wrong.
    mcpUrl: process.env.BRAIN_MCP_URL,
    selfHost: false,
    clients: [],
    dryRun: false,
    noBrowser: false,
    apiKey: process.env.BRAIN_MCP_API_KEY,
    keyFromStdin: false,
    namespace: undefined,
    machine: "",
    keepSkills: false,
    keepKey: false,
  };

  let i = 0;
  // A leading bare word is the command.
  const first = argv[0];
  if (first && !first.startsWith("-")) {
    switch (first) {
      case "connect":
      case "disconnect":
      case "doctor":
      case "help":
        parsed.command = first;
        break;
      default:
        throw new UsageError(`unknown command "${first}"${suggestion(first)}`);
    }
    i = 1;
  }

  for (; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) break;
    const next = (): string => {
      const value = argv[++i];
      if (value === undefined) throw new UsageError(`${arg} needs a value`);
      return value;
    };
    if (
      first === "doctor" &&
      !["--client", "-h", "--help", "-v", "--version"].includes(arg)
    ) {
      throw new UsageError(`doctor does not accept "${arg}"`);
    }
    switch (arg) {
      case "--backend":
        parsed.backendUrl = next();
        break;
      case "--local":
        parsed.backendUrl = LOCAL_BACKEND;
        break;
      case "--mcp-url":
        parsed.mcpUrl = next();
        break;
      case "--self-host":
        parsed.selfHost = true;
        break;
      case "--client":
        parsed.clients.push(next());
        break;
      case "--key-stdin":
        parsed.keyFromStdin = true;
        break;
      case "--namespace":
        parsed.namespace = next();
        break;
      case "--machine":
        parsed.machine = next();
        break;
      case "--dry-run":
        parsed.dryRun = true;
        break;
      case "--no-browser":
        parsed.noBrowser = true;
        break;
      case "--keep-skills":
        parsed.keepSkills = true;
        break;
      case "--keep-key":
        parsed.keepKey = true;
        break;
      case "-h":
      case "--help":
        parsed.command = "help";
        break;
      case "-v":
      case "--version":
        parsed.command = "version";
        break;
      default:
        throw new UsageError(`unknown option "${arg}"`);
    }
  }

  parsed.machine = parsed.machine.trim() || machineName();
  parsed.backendUrl = parsed.backendUrl?.trim().replace(/\/+$/, "") || undefined;
  // Not stripped of a trailing slash: this is a full endpoint path (`…/mcp`),
  // not a base, and trimming it would be trimming someone's route.
  if (parsed.mcpUrl !== undefined && parsed.mcpUrl.trim() === "") {
    parsed.mcpUrl = undefined;
  }
  return parsed;
}

export const USAGE = `
  brain — connect your agents to Brain

  Usage
    npx @brain-db/cli --backend <url> set this machine up
    npx @brain-db/cli doctor          check that it actually works
    npx @brain-db/cli disconnect      remove it from this machine

  Options
    --backend <url>      the Brain to connect to; connect needs this
                         or --local (or BRAIN_MCP_BACKEND_URL)
    --local              connect to the local stack (${LOCAL_BACKEND})
    --mcp-url <url>      the MCP endpoint to point clients at
                         (default: whatever the backend hands out)
    --self-host          run the MCP server locally instead of dialling
                         the hosted one — for self-hosting and CI
    --client <id>        select only this client; repeatable
                         doctor supports ${DOCTOR_CLIENT_IDS.join(" and ")}
                         (${knownIds().join(", ")})
    --key-stdin          read the key from stdin instead of opening the
                         browser — for CI and headless machines; or set
                         BRAIN_MCP_API_KEY. A key is never an argument
    --namespace <name>   require a supplied key's namespace at its issuer
                         to match this name
    --machine <name>     what to call this machine on the approval screen
                         (default: the computer's name)
    --no-browser         print the URL instead of opening one
    --keep-skills        disconnect: leave the shared skills in place
    --keep-key           disconnect: preserve an otherwise revocable key
                         (only proven unshared handoff keys are eligible
                         for revocation by default)
    --dry-run            say what would change, write nothing; connect
                         opens no approval request
    -h, --help           this
    -v, --version        print the version
`;

/**
 * ", did you mean …" for a command word we do not have.
 *
 * Only for the words people actually type for these two things. `uninstall`
 * and `remove` are what somebody reaches for when they want Brain gone, and
 * `unknown command "uninstall"` followed by a usage block leaves them to spot
 * `disconnect` in a list — which is a worse answer than the one line that
 * names it.
 */
function suggestion(word: string): string {
  const near: Record<string, Parsed["command"]> = {
    uninstall: "disconnect",
    remove: "disconnect",
    rm: "disconnect",
    reset: "disconnect",
    clean: "disconnect",
    install: "connect",
    setup: "connect",
    init: "connect",
    login: "connect",
    check: "doctor",
    status: "doctor",
  };
  const match = near[word.toLowerCase()];
  return match ? ` — did you mean \`${match}\`?` : "";
}

/** Dispatch. Returns a process exit code. */
export async function main(
  argv: string[],
  version: string,
  stdin: NodeJS.ReadableStream & { isTTY?: boolean } = process.stdin,
): Promise<number> {
  let parsed: Parsed;
  try {
    parsed = parse(argv);
  } catch (err) {
    return refuse(err instanceof Error ? err.message : String(err));
  }
  if (parsed.keyFromStdin) {
    if (stdin.isTTY) {
      return refuse("--key-stdin reads the key from a pipe: printf '%s' \"$KEY\" | …");
    }
    const key = (await readAll(stdin)).trim();
    if (key === "") return refuse("--key-stdin read no key from stdin");
    parsed.apiKey = key;
  }

  switch (parsed.command) {
    case "help":
      say(USAGE);
      return 0;
    case "version":
      // The one thing that goes to stdout, because it is a value somebody
      // might capture.
      process.stdout.write(`${version}\n`);
      return 0;
    case "doctor":
      return doctor({ version, clients: parsed.clients });
    case "disconnect":
      return disconnect({
        clients: parsed.clients,
        keepSkills: parsed.keepSkills,
        dryRun: parsed.dryRun,
        apiKey: parsed.apiKey,
        backendUrl: parsed.backendUrl,
        keepKey: parsed.keepKey,
      });
    case "connect":
      if (parsed.backendUrl === undefined) {
        return refuse(
          `connect needs the Brain to connect to: --backend <url>, or --local for ${LOCAL_BACKEND}`,
        );
      }
      return connect({
        backendUrl: parsed.backendUrl,
        mcpUrl: parsed.mcpUrl,
        selfHost: parsed.selfHost,
        clients: parsed.clients,
        dryRun: parsed.dryRun,
        noBrowser: parsed.noBrowser,
        apiKey: parsed.apiKey,
        namespace: parsed.namespace,
        machine: parsed.machine,
      });
  }
}

/** Everything a stream yields until it ends, as UTF-8. */
async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  let text = "";
  for await (const chunk of stream) {
    text += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
  }
  return text;
}

/** Report a usage mistake with the usage text; the exit code is 1. */
function refuse(message: string): number {
  say();
  say(`  ✗ ${message}`);
  say(USAGE);
  return 1;
}
