/**
 * `brain connect` — the whole setup, in one command.
 *
 * ```text
 *   open a session  →  send the human to the browser  →  wait on the stream
 *                   →  collect the credential  →  configure every client
 * ```
 *
 * ## The order is the design
 *
 * Nothing is written until the credential is in hand. A half-configured
 * machine is worse than an unconfigured one: the failure arrives later,
 * somewhere else, as a broken tool inside an agent turn rather than as an
 * error at the moment of setup.
 *
 * ## What the human sees, and why
 *
 * The code is printed **before** the browser opens, and prominently. It is the
 * only thing standing between "someone sent me a link" and "a key to my
 * account is on someone else's laptop", so it has to be visible in the
 * terminal the person is actually looking at, not buried under the URL.
 */

import { hostname, userInfo } from "node:os";
import {
  BEARER_ENV_VAR,
  type ClientTarget,
  type Outcome,
  SERVER_NAME,
  SERVER_PACKAGE,
  type ServerSpec,
  detect,
  install,
  installSkills,
  knownIds,
  resolveClients,
  skillDirs,
} from "../clients/index.js";
import { serverPackageSpec } from "../clients/install.js";
import {
  ConnectClient,
  ConnectError,
  type ConnectStatus,
  type Grant,
  type Session,
} from "../connect/index.js";
import {
  type Mark,
  callout,
  dim,
  field,
  heading,
  item,
  mask,
  nextSteps,
  openBrowser,
  problem,
  say,
  section,
  waiting,
} from "../ui.js";

/** The backend a plain `brain connect` talks to. */
export const DEFAULT_BACKEND = "https://api.stg.arc-labs.ai";

/**
 * The hosted MCP endpoint used when the backend does not name its own.
 *
 * A fallback for `--key` installs only. The browser handoff gets the endpoint
 * from the grant, because the deployment that issued the key is the one that
 * knows where its MCP server lives — and a CLI that preferred this constant
 * would quietly point a self-hosted user's editors at Arc Labs' staging.
 */
/* THERE IS NO COMPILED-IN MCP ENDPOINT, and that is the architecture.
   One URL is supplied — the backend — and the deployment at it answers for
   everything else about itself, over `GET /v1/connect/config`. A constant
   here would be a SECOND copy of a value this package does not own: it has to
   track a deployment it cannot see, and when the two disagree the install
   still reports success, having pointed the machine's editors at somebody
   else's server. That is not hypothetical — it is what shipped, and what the
   `--backend` flag made reachable the moment anyone self-hosted.

   `DEFAULT_BACKEND` stays because it is the one value a bootstrap genuinely
   cannot discover: you must know where to dial before anything can answer. */

export type ConnectOptions = {
  backendUrl: string;
  /** Override the MCP endpoint the clients are pointed at. */
  mcpUrl: string | undefined;
  /**
   * Configure the stdio package to run locally instead of dialling a hosted
   * server. For self-hosting and for CI, never the default — see
   * {@link StdioSpec}.
   */
  selfHost: boolean;
  /** Restrict to these client ids. Empty means every detected client. */
  clients: string[];
  dryRun: boolean;
  /** Do not try to open a browser; just print the URL. */
  noBrowser: boolean;
  /** Skip the handoff and use this key. For CI and headless machines. */
  apiKey: string | undefined;
  /** Namespace for a `--key` install, where no browser picked one. */
  namespace: string | undefined;
  machine: string;
};

/** Run the command. Returns a process exit code. */
export async function connect(options: ConnectOptions): Promise<number> {
  heading(
    "brain connect",
    "Give the agents on this machine a memory they keep between sessions.",
  );

  // Argument errors first — before a session is opened, a browser launched or
  // a human asked for anything. A typo in `--client` should not cost a round
  // trip and an approval to discover, and the answer should be about the typo
  // rather than about whatever failed next.
  const chosen = resolveClients(options.clients);
  if (!Array.isArray(chosen)) {
    problem(chosen.what, chosen.remedy);
    return 1;
  }

  // What this run is working with, stated up front. Someone about to authorise
  // something should not have to infer the backend or which clients are in
  // scope from what happens afterwards.
  const explicit = options.clients.length > 0;
  const present = chosen.filter((t) => (explicit ? true : detect(t)));

  say();
  field("backend", options.backendUrl);
  field("machine", options.machine);
  field(
    "clients",
    present.length > 0 ? present.map((t) => t.label).join(", ") : dim("none found"),
  );

  if (present.length === 0) {
    problem(
      "No supported agent client found on this machine.",
      `Install one, or name it anyway: --client ${knownIds().join("|")}`,
    );
    return 1;
  }

  const grant = options.apiKey
    ? await directGrant(options)
    : await handoff(options, present);
  if (typeof grant === "number") return grant;

  // What arrived. The key is masked rather than hidden entirely: seeing a
  // prefix is how someone matches this against a row in the dashboard's key
  // list later, and it is the proof that a real credential came back.
  section("granted");
  field(
    "namespace",
    grant.space ? `${grant.namespace} / ${grant.space}` : grant.namespace,
  );
  field("key", mask(grant.apiKey));

  const spec = specFor(grant, options);
  field(
    "server",
    spec.transport === "http"
      ? `${spec.url} ${dim("— remote, over Streamable HTTP")}`
      : dim(
          `local — every client runs ${SERVER_PACKAGE} on this machine, because ${
            options.selfHost
              ? "--self-host asked for it"
              : "the deployment that issued this key hosts no MCP server"
          }`,
        ),
  );

  section(options.dryRun ? "would configure" : "configured");
  const outcomes: Outcome[] = present.map((t) => install(t, spec, options.dryRun));
  for (const outcome of outcomes) {
    item(markOf(outcome.status), outcome.client.label, outcome.detail);
  }

  // Skills last, into the directories the clients found here actually read.
  // Dropping files into a directory nothing on this machine reads is litter.
  const dirs = skillDirs(present);
  if (dirs.length > 0) {
    for (const skill of installSkills(options.dryRun, dirs)) {
      item(
        skill.status === "failed" ? "fail" : skill.status === "skipped" ? "skip" : "ok",
        `skill: ${skill.name}`,
        skill.detail,
      );
    }
  }

  // A client with the tools and no skill is the one state this installer
  // cannot fix for the user, so it is named rather than left to look like a
  // clean success.
  for (const client of present) {
    if (client.skills.kind !== "none") continue;
    item("warn", client.label, `has the tools and no skill — ${client.skills.step}`);
  }

  const failed = outcomes.filter((o) => o.status === "failed");
  const configured = outcomes.filter((o) => o.status === "configured");

  if (options.dryRun) {
    nextSteps("dry run", ["Nothing was written. Drop --dry-run to apply the above."]);
    return 0;
  }

  if (configured.length > 0) {
    // The restart is the step people miss, so it is first and it names the
    // action for each client rather than saying "restart your clients" — a
    // server list is read at start-up, so a configured client that is already
    // running still knows nothing about Brain, and some of them pick the
    // change up with less than a restart.
    const steps = ["Pick up the new server:"];
    for (const outcome of configured) {
      steps.push(dim(`  ${outcome.client.label} — ${outcome.client.restart}`));
    }

    // Some clients store only the NAME of an environment variable to read the
    // bearer token from, never the token — Codex is one. Their config is
    // complete and they still cannot authenticate until the variable is
    // exported, so this is the one place the key is printed in full: without
    // it the install is finished, reports success, and does not work.
    const needsExport = configured.filter((o) => usesBearerEnvVar(o.client));
    if (needsExport.length > 0 && spec.transport === "http") {
      steps.push(
        "",
        `${needsExport.map((o) => o.client.label).join(" and ")} store${needsExport.length === 1 ? "s" : ""} only the NAME of the variable to read the key from — its own CLI takes no literal token — so until this is exported ${needsExport.length === 1 ? "it is" : "they are"} configured and cannot authenticate:`,
        dim(`  export ${BEARER_ENV_VAR}=${spec.apiKey}`),
        dim("  Put that in your shell profile, then open a new shell."),
      );
    }

    steps.push(
      "",
      "Then ask your agent:",
      dim('  "remember that I prefer pnpm over npm"'),
      dim('  "what do you remember about my tooling?"'),
      "",
      `${dim("Not working?")} brain doctor ${dim("calls the server and tells you why.")}`,
    );
    nextSteps("next", steps);
  }

  if (failed.length > 0) {
    problem(
      `${failed.length} of ${outcomes.length} clients could not be configured.`,
      configured.length > 0
        ? "The rest are ready — the lines marked ✗ above say what went wrong."
        : "The lines marked ✗ above say what went wrong.",
    );
    return 1;
  }
  return 0;
}

/** An install outcome's mark. */
function markOf(status: Outcome["status"]): Mark {
  switch (status) {
    case "configured":
      return "ok";
    case "skipped":
      return "skip";
    case "failed":
      return "fail";
  }
}

/**
 * The browser handoff.
 *
 * Returns the grant, or an exit code when it could not get one.
 */
async function handoff(
  options: ConnectOptions,
  present: ClientTarget[],
): Promise<Grant | number> {
  const client = new ConnectClient({ backendUrl: options.backendUrl });

  let session: Session;
  try {
    session = await client.begin({
      machine: options.machine,
      clients: present.map((t) => t.id),
    });
  } catch (err) {
    return fail(err);
  }

  // Say what approving will do BEFORE showing the thing that does it. The
  // browser step is the irreversible one, and nobody should arrive at it
  // having to guess what they are agreeing to.
  section("approve");
  say("    Your browser will ask you to confirm the code below. Approving creates");
  say("    an API key in your account and sends it to this machine — nothing is");
  say("    created until you do.");

  // The code gets a box of its own. It is the only defence against a link
  // somebody else sent, and a code set in a paragraph is a code that gets
  // mistyped or skipped.
  callout("Confirm this code in your browser", session.userCode);

  const opened = options.noBrowser ? false : await openBrowser(session.approveUrl);
  if (opened) {
    say(`  ${dim("Opened")} ${session.approveUrl}`);
    say(`  ${dim("If nothing opened, paste that link.")}`);
  } else {
    say(`  ${dim("Open this link:")}`);
    say(`  ${session.approveUrl}`);
  }
  say();

  // One handle, reassigned. The first version created the second spinner and
  // threw the handle away, so its interval ran for the life of the process —
  // which also stopped the process exiting, since an active timer keeps the
  // event loop alive.
  let spinner = waiting("waiting for you to approve…");
  let status: ConnectStatus;
  try {
    status = await client.watch(session, (next) => {
      // `approving` means a human clicked and the key is being minted. Worth
      // showing: it is the moment the wait changes from "someone needs to
      // act" to "the server is working", and they look identical otherwise.
      if (next === "approving") {
        spinner.stop();
        spinner = waiting("approved — creating your key…");
      }
    });
  } catch (err) {
    spinner.stop();
    return fail(err);
  }
  spinner.stop();

  switch (status) {
    case "approved":
      break;
    case "collected":
      problem(
        "A credential for this request has already been collected.",
        "If that was not you, revoke the key in the dashboard. Otherwise run connect again.",
      );
      return 1;
    case "denied":
      problem(
        "Declined in the browser.",
        "No key was created and nothing on this machine was changed.",
      );
      return 1;
    case "expired":
      problem(
        "That request expired before it was approved.",
        "Requests are good for a few minutes. Run connect again.",
      );
      return 1;
    default:
      problem(
        "The request could not be completed.",
        "Nothing was configured. Run connect again.",
      );
      return 1;
  }

  try {
    return await client.claim(session);
  } catch (err) {
    return fail(err);
  }
}

/**
 * Whether this client authenticates from an environment variable rather than
 * from something we can store for it.
 *
 * Keyed on the writer, because that is what decides it: the `cli` writer hands
 * the job to the client's own `mcp add`, and the one we shell out to takes
 * `--bearer-token-env-var` and nothing else.
 */
function usesBearerEnvVar(target: ClientTarget): boolean {
  return target.writer.kind === "cli";
}

/**
 * Decide what to point the clients at.
 *
 * Remote whenever there is an endpoint to dial, because that is the whole
 * shape of this product: Brain hosts the MCP server, so a client holds a URL
 * and a key and runs nothing. The local path exists for the two cases that
 * genuinely need it — a self-hosted deployment, and `--self-host` — and is
 * never chosen by default.
 */
export function specFor(grant: Grant, options: ConnectOptions): ServerSpec {
  const url = options.mcpUrl ?? grant.mcpUrl;
  if (!options.selfHost && url) {
    return {
      transport: "http",
      name: SERVER_NAME,
      url,
      apiKey: grant.apiKey,
      backendUrl: grant.backendUrl,
    };
  }
  return {
    transport: "stdio",
    name: SERVER_NAME,
    command: "npx",
    args: ["-y", serverPackageSpec(), "--stdio"],
    env: {
      BRAIN_MCP_BACKEND_URL: grant.backendUrl,
      BRAIN_MCP_API_KEY: grant.apiKey,
    },
  };
}

/**
 * A grant assembled from `--key`, for CI and headless machines.
 *
 * ## It asks the backend who the key is, rather than requiring `--namespace`
 *
 * `--namespace` used to be mandatory here, and it bought nothing: the value
 * was printed in the `granted` block and never used again. Nothing checked it
 * against the key, so a typo printed a namespace this machine was not
 * actually writing to — and the flag could not be filled in honestly by the
 * one caller that matters. The dashboard knows a key's namespace **id**, a
 * uuid; the CLI wants its slug. So the command the Keys page could print was
 * either wrong or incomplete.
 *
 * A key already knows. `whoami` returns the namespace and space it resolves
 * to, which is the truth rather than a restatement of what somebody typed.
 *
 * **And it fails here instead of later.** The old path configured all six
 * clients with an unvalidated key: a revoked one wrote the plugin, the OS
 * keychain and four config files, reported success in every row, and was
 * discovered only by `doctor` — or by an agent, mid-task. One request before
 * the first write turns that into a refusal with a remedy.
 *
 * `--namespace` survives as an override for an install that cannot reach the
 * backend at all, where a label is better than a stall.
 */
async function directGrant(options: ConnectOptions): Promise<Grant | number> {
  const apiKey = options.apiKey ?? "";
  /* ASK THE DEPLOYMENT; DO NOT ASSUME IT.
     This used to fill the gap with a compiled-in endpoint belonging to ONE
     deployment, while `--backend` chooses another: pointed at a local or
     self-hosted Brain it wrote every client a config dialling arc-labs
     staging, carrying a key that deployment never issued, and reported
     `configured ✓`. That is the exact failure `Grant.mcpUrl` forbids by
     having no default of its own.

     It runs before the `--namespace` short-circuit below, so an install that
     skips the key check still configures the right endpoint. */
  const announced = await deployment(options.backendUrl);
  const base = {
    apiKey,
    space: undefined as string | undefined,
    /* The deployment's own public name wins over the address we happened to
       dial — behind a load balancer the two differ, and a client must be given
       the one that resolves from anywhere. This is what the handoff already
       does with `backend_url`; the two ways in must not disagree about it. */
    backendUrl:
      (announced.kind === "ok" ? announced.backendUrl : undefined) ?? options.backendUrl,
    /* Whatever the deployment named, or nothing. `specFor` turns nothing into
       the local server pointed at `backendUrl`; `--mcp-url` overrides both. */
    mcpUrl: announced.kind === "ok" ? announced.mcpUrl : undefined,
  };

  // An explicit namespace is taken at its word and the call is skipped: that
  // is what makes this usable on a machine with no route to the backend.
  if (options.namespace) {
    return { ...base, namespace: options.namespace };
  }

  const spinner = waiting("checking the key…");
  const identity = await whoami(options.backendUrl, apiKey);
  spinner.stop();

  if (identity.kind === "refused") {
    problem(
      "That key was refused.",
      "The backend does not recognise it, or it has been revoked. Mint a replacement in the dashboard — nothing on this machine was changed.",
    );
    return 1;
  }
  if (identity.kind === "unreachable") {
    problem(
      `Could not reach ${options.backendUrl} to check the key.`,
      `${identity.detail}. Pass --namespace to set this machine up anyway, without the check.`,
    );
    return 1;
  }
  return { ...base, namespace: identity.namespace, space: identity.space };
}

/** What a deployment said about itself, if it said anything. */
type Deployment =
  | { kind: "ok"; backendUrl: string | undefined; mcpUrl: string | undefined }
  | { kind: "silent" };

/**
 * Ask the deployment where to point clients.
 *
 * The handoff hands these out at the end of a browser approval; this is the
 * same two values, readable by a machine that already has a key and will never
 * open a session — CI, a container, any `--key` install.
 *
 * SILENCE IS AN ANSWER, and the safe one. A deployment too old to serve the
 * route, one with the handoff disabled, or one that cannot be reached at all
 * tells us nothing about a hosted MCP server, and "nothing" must not become a
 * guess: it becomes the local stdio server pointed at that same backend, which
 * works everywhere and lies nowhere. The timeout is short for the same reason
 * — this is a bootstrap nicety, and an unreachable backend should cost an
 * install a moment, not a stall.
 */
async function deployment(backendUrl: string): Promise<Deployment> {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetch(`${backendUrl}/v1/connect/config`, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) return { kind: "silent" };
    const body: unknown = await response.json();
    return {
      kind: "ok",
      backendUrl: readString(body, "backend_url"),
      mcpUrl: readString(body, "mcp_url"),
    };
  } catch {
    return { kind: "silent" };
  } finally {
    clearTimeout(deadline);
  }
}

/** What `whoami` had to say about a key. */
type Identity =
  | { kind: "ok"; namespace: string; space: string | undefined }
  | { kind: "refused" }
  | { kind: "unreachable"; detail: string };

/**
 * Who a key resolves to, straight from the backend.
 *
 * A bare `fetch` rather than the SDK, for the same reason this package has no
 * runtime dependencies: `npx` pays for every one of them in cold-start time,
 * and this is one GET.
 */
async function whoami(backendUrl: string, apiKey: string): Promise<Identity> {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`${backendUrl}/v1/whoami`, {
      headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
      signal: controller.signal,
    });
    // 403 as well as 401: a key that exists but may not read its own identity
    // is not a key this install can describe, and proceeding would print a
    // namespace nobody confirmed.
    if (response.status === 401 || response.status === 403) {
      return { kind: "refused" };
    }
    if (!response.ok) {
      return { kind: "unreachable", detail: `it answered ${response.status}` };
    }
    const body: unknown = await response.json();
    const namespace = readString(body, "namespace");
    if (namespace === undefined) {
      return { kind: "unreachable", detail: "it answered without a namespace" };
    }
    // NO SPACE. `whoami` answers with `space_id`, Brain's own uuid — and the
    // field beside it prints a SLUG ("namespace / space"), so putting a uuid
    // there would be noise where a name belongs. The handoff carries a real
    // slug because the dashboard picked one; this path has none, and an
    // honest blank beats a confident identifier.
    return { kind: "ok", namespace, space: undefined };
  } catch (err) {
    if (controller.signal.aborted) {
      return { kind: "unreachable", detail: "it did not answer within 15s" };
    }
    return {
      kind: "unreachable",
      detail: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(deadline);
  }
}

/** One string field out of a body whose shape is the server's to choose. */
function readString(body: unknown, field: string): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const value = (body as Record<string, unknown>)[field];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** Print a failure and return the exit code. */
function fail(err: unknown): number {
  const message = err instanceof Error ? err.message : String(err);
  // The remedy depends on what kind of failure it was, and the typed
  // discriminant is what makes that choosable rather than guessed from wording.
  const remedy =
    err instanceof ConnectError
      ? {
          transport: "Check the address and your connection, then try again.",
          gone: "Run connect again to start a fresh request.",
          unauthorized: "Run connect again to start a fresh request.",
          "already-collected": undefined,
          server: "This is a problem on the server's side. Try again shortly.",
          unsupported: undefined,
          cancelled: undefined,
          malformed: undefined,
        }[err.kind]
      : undefined;
  problem(message, remedy);
  say();
  say(`  ${dim("Nothing on this machine was changed.")}`);
  return 1;
}

/** A name for this machine, for the approval screen and the key's label. */
export function defaultMachineName(): string {
  const host = hostname().replace(/\.local$/, "");
  if (host) return host;
  try {
    return `${userInfo().username}'s machine`;
  } catch {
    return "this machine";
  }
}
