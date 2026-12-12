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
 * App configuration is written only after a grant has been accepted.
 *
 * ## What the human sees, and why
 *
 * The code is printed **before** the browser opens, and prominently. It is the
 * only thing standing between "someone sent me a link" and "a key to my
 * account is on someone else's laptop", so it has to be visible in the
 * terminal the person is actually looking at, not buried under the URL.
 */

import { homedir } from "node:os";
import {
  type ClientTarget,
  type Outcome,
  SERVER_NAME,
  SERVER_PACKAGE,
  type ServerSpec,
  detect,
  installForConnect,
  installInstructions,
  installSkills,
  instructionsFile,
  knownIds,
  packageSkills,
  resolveClients,
  skillArchivesDir,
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
import { machineIdFor } from "../connect/machine-id.js";
import { fetchFromCli } from "../connect/session.js";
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

/* There is no compiled-in backend and no compiled-in MCP endpoint. The
   caller names the backend (`--backend <url>`, or `--local`), and the
   deployment at it answers for everything else about itself over
   `GET /v1/connect/config`. */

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
  /** Namespace for a supplied-key install, where no browser picked one. */
  namespace: string | undefined;
  machine: string;
};

type Routing =
  | { kind: "fixed"; space: string }
  | { kind: "project-folder" }
  /** A dry run of the browser handoff: the space is chosen when someone approves. */
  | { kind: "on-approval" }
  | { kind: "unresolved"; reason: "namespace-override" | "identity-no-space" };

type ConnectGrant = Omit<Grant, "id" | "space"> & { routing: Routing };
type BrowserHandoff = {
  grant: ConnectGrant;
  reportApps: (apps: Parameters<ConnectClient["reportApps"]>[1]) => Promise<void>;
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

  let grant: ConnectGrant;
  let reportApps: BrowserHandoff["reportApps"] | undefined;
  try {
    if (options.apiKey) {
      const direct = await directGrant(options);
      if (typeof direct === "number") return direct;
      grant = direct;
      machineIdFor(homedir(), options.dryRun);
    } else if (options.dryRun) {
      grant = await preview(options);
    } else {
      const machineId = machineIdFor(homedir(), options.dryRun);
      const browser = await handoff(options, present, machineId);
      if (typeof browser === "number") return browser;
      grant = browser.grant;
      reportApps = browser.reportApps;
    }
  } catch (err) {
    return fail(err);
  }

  // What arrived. The key is masked rather than hidden entirely: seeing a
  // prefix is how someone matches this against a row in the dashboard's key
  // list later, and it is the proof that a real credential came back.
  if (grant.routing.kind === "on-approval") {
    section("would be granted");
    field("namespace", dim("chosen when you approve"));
    field("key", dim("created when you approve"));
  } else {
    section("granted");
    field(
      "namespace",
      grant.routing.kind === "fixed"
        ? `${grant.namespace} / ${grant.routing.space}`
        : grant.namespace,
    );
    field("key", mask(grant.apiKey));
  }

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
  const outcomes: Outcome[] = present.map((t) =>
    installForConnect(t, spec, options.dryRun),
  );
  const failed = outcomes.filter((o) => o.status === "failed");
  const configured = outcomes.filter((o) => o.status === "configured");
  if (!options.dryRun && reportApps) {
    try {
      await reportApps({
        configured: configured.map((outcome) => outcome.client.id),
        failed: failed.map((outcome) => outcome.client.id),
      });
    } catch {
      item("warn", "app report", "Could not send installation results to Brain.");
    }
  }
  for (const outcome of outcomes) {
    item(markOf(outcome.status), outcome.client.label, outcome.detail);
    if (
      outcome.status === "configured" &&
      grant.routing.kind === "project-folder" &&
      outcome.client.id !== "claude-code"
    ) {
      item(
        "warn",
        outcome.client.label,
        "project-folder routing is unavailable in this app; no fixed space was configured",
      );
    }
  }
  if (grant.routing.kind === "unresolved") {
    item(
      "warn",
      "space",
      grant.routing.reason === "namespace-override"
        ? "space resolution was skipped because --namespace was supplied"
        : "the identity response supplied no usable space selector",
    );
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

  // A client with no hooks uses Brain only when the model decides to. One that
  // reads a user-level instructions file every session gets the standing
  // instruction to recall and remember, once per file.
  const files = new Set(
    present
      .filter(
        (client) => options.dryRun || configured.some((o) => o.client.id === client.id),
      )
      .flatMap((client) => instructionsFile(client.id) ?? []),
  );
  for (const file of files) {
    const written = installInstructions(file, options.dryRun);
    item(
      written.status === "failed" ? "fail" : written.status === "skipped" ? "skip" : "ok",
      "instructions",
      written.detail,
    );
  }

  // A client that takes skills only as uploads gets the archives built; the
  // upload is the one step left to the user, so it names the folder to drag from.
  const uploads = present.filter((client) => client.skills.kind === "upload");
  if (uploads.length > 0) {
    const archives = skillArchivesDir();
    const built = packageSkills(options.dryRun, archives);
    for (const archive of built) {
      item(
        archive.status === "failed"
          ? "fail"
          : archive.status === "skipped"
            ? "skip"
            : "ok",
        `archive: ${archive.name}`,
        archive.detail,
      );
    }
    for (const client of uploads) {
      if (client.skills.kind !== "upload") continue;
      item(
        "warn",
        client.label,
        `${options.dryRun ? "would need" : "needs"} its skills uploaded by hand: ${client.skills.step}, from ${archives}`,
      );
    }
  }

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
 * A dry run of the browser handoff.
 *
 * Opens no session: the backend records nothing, no code is shown and nothing
 * waits for an approval. The one request is the read-only
 * `GET /v1/connect/config`, so the preview points clients at the endpoint the
 * deployment would hand out. The grant carries no key; a dry run writes nothing
 * that could use one.
 */
async function preview(options: ConnectOptions): Promise<ConnectGrant> {
  section("approve");
  say(`    ${dim("Skipped in a dry run: no approval request was opened.")}`);
  say(`    ${dim("Without --dry-run, your browser asks you to approve this machine.")}`);
  const announced = await deployment(options.backendUrl);
  return {
    apiKey: "",
    namespace: "",
    backendUrl:
      (announced.kind === "ok" ? announced.backendUrl : undefined) ?? options.backendUrl,
    mcpUrl: announced.kind === "ok" ? announced.mcpUrl : undefined,
    routing: { kind: "on-approval" },
  };
}

/**
 * The browser handoff.
 *
 * Returns the grant, or an exit code when it could not get one.
 */
async function handoff(
  options: ConnectOptions,
  present: ClientTarget[],
  machineId: string,
): Promise<BrowserHandoff | number> {
  const client = new ConnectClient({ backendUrl: options.backendUrl });

  let session: Session;
  try {
    session = await client.begin({
      machine: options.machine,
      machineId,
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
        "No key was created and no app configuration changed.",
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
    const { space, apiKey, namespace, backendUrl, mcpUrl } = await client.claim(session);
    return {
      grant: {
        apiKey,
        namespace,
        backendUrl,
        mcpUrl,
        routing: space === null ? { kind: "project-folder" } : { kind: "fixed", space },
      },
      reportApps: (apps) => client.reportApps(session, apps),
    };
  } catch (err) {
    return fail(err);
  }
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
export function specFor(grant: ConnectGrant, options: ConnectOptions): ServerSpec {
  const space = grant.routing.kind === "fixed" ? grant.routing.space : undefined;
  const url = options.mcpUrl ?? grant.mcpUrl;
  if (!options.selfHost && url) {
    return {
      transport: "http",
      name: SERVER_NAME,
      url,
      apiKey: grant.apiKey,
      backendUrl: grant.backendUrl,
      ...(space === undefined ? {} : { space }),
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
      ...(space === undefined ? {} : { BRAIN_SPACE: space }),
    },
  };
}

/**
 * A grant assembled from a supplied key (`--key-stdin` or `BRAIN_MCP_API_KEY`), for CI and headless machines.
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
async function directGrant(options: ConnectOptions): Promise<ConnectGrant | number> {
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
    return {
      ...base,
      namespace: options.namespace,
      routing: { kind: "unresolved", reason: "namespace-override" },
    };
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
  return {
    ...base,
    namespace: identity.namespace,
    routing:
      identity.space === undefined
        ? { kind: "unresolved", reason: "identity-no-space" }
        : { kind: "fixed", space: identity.space },
  };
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
 * open a session — CI, a container, any supplied-key install.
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
    const response = await fetchFromCli(
      globalThis.fetch,
      `${backendUrl}/v1/connect/config`,
      { headers: { accept: "application/json" }, signal: controller.signal },
      5_000,
    );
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
    const response = await fetchFromCli(
      globalThis.fetch,
      `${backendUrl}/v1/whoami`,
      {
        headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
        signal: controller.signal,
      },
      15_000,
    );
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
    // `space` is the space's slug, or its id when it has no slug: either one
    // addresses it in `X-Brain-Space`.
    const space = readString(body, "space");
    const trimmed = space?.trim();
    return { kind: "ok", namespace, space: trimmed ? trimmed : undefined };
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
          forbidden: undefined,
          "already-collected": undefined,
          server: "This is a problem on the server's side. Try again shortly.",
          "rate-limited": undefined,
          unsupported: undefined,
          cancelled: undefined,
          malformed: undefined,
        }[err.kind]
      : undefined;
  problem(message, remedy);
  say();
  say(`  ${dim("No app configuration changed.")}`);
  return 1;
}
