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
import { join } from "node:path";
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
import {
  type Artifact,
  InstallOwnership,
  InstallOwnershipBusy,
  InstallRecoveryError,
  NATIVE_STAGE,
  type NativeIntent,
  credentialIdentity,
  issuerOf,
  lockInstallOwnership,
} from "../clients/install-ownership.js";
import {
  fileInstallIntent,
  observeInstall,
  serverIdentity,
  serverLocation,
  serverPackageSpec,
} from "../clients/install.js";
import {
  ConnectClient,
  ConnectError,
  type ConnectStatus,
  type Grant,
  type Session,
} from "../connect/index.js";
import { machineIdFor } from "../connect/machine-id.js";
import { deploymentUrl, fetchFromCli, parseDeployment } from "../connect/session.js";
import { EXIT_CODE, type ExitCode } from "../exit-code.js";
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
  /** Expected namespace for a supplied-key install. */
  namespace: string | undefined;
  machine: string;
};

type ConnectGrant = Omit<Grant, "id">;
type VerifiedGrant = ConnectGrant & { spaceId: string };
type Preview = Omit<ConnectGrant, "space"> & { space?: never; spaceId?: never };

type BrowserHandoff = {
  grant: ConnectGrant;
  reportApps: (apps: Parameters<ConnectClient["reportApps"]>[1]) => Promise<void>;
};

/** Run the command. Returns a process exit code. */
export async function connect(options: ConnectOptions): Promise<ExitCode> {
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
    return EXIT_CODE.FAILURE;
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
    return EXIT_CODE.FAILURE;
  }

  let grant: VerifiedGrant | Preview;
  let spec: ServerSpec;
  let reportApps: BrowserHandoff["reportApps"] | undefined;
  try {
    deploymentUrl(options.backendUrl, "backend");
    if (options.mcpUrl !== undefined) deploymentUrl(options.mcpUrl, "mcp-url");
    if (options.namespace !== undefined && options.apiKey === undefined) {
      problem(
        "--namespace requires a supplied key.",
        "Choose the workspace in the browser.",
      );
      return EXIT_CODE.FAILURE;
    }
    if (options.apiKey !== undefined) {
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
      const approved = browser.grant;
      const workspace = await whoami(options.backendUrl, approved.apiKey);
      if (
        workspace.kind !== "ok" ||
        !workspace.space ||
        !workspace.spaceId ||
        workspace.namespace !== approved.namespace ||
        (workspace.space !== approved.space && workspace.spaceId !== approved.space)
      ) {
        problem(
          "Could not verify the approved workspace.",
          "Check the workspace selection and run connect again.",
        );
        return EXIT_CODE.FAILURE;
      }
      grant = { ...approved, namespace: workspace.namespace, spaceId: workspace.spaceId };
      reportApps = browser.reportApps;
    }
    spec = specFor(grant, options);
  } catch (err) {
    return fail(err);
  }

  // What arrived. The key is masked rather than hidden entirely: seeing a
  // prefix is how someone matches this against a row in the dashboard's key
  // list later, and it is the proof that a real credential came back.
  if (grant.space === undefined) {
    section("would be granted");
    field("namespace", dim("chosen when you approve"));
    field("key", dim("created when you approve"));
  } else {
    section("granted");
    field("namespace", `${grant.namespace} / ${grant.space}`);
    field("key", mask(grant.apiKey));
  }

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

  let release: (() => void) | undefined;
  try {
    if (!options.dryRun) release = lockInstallOwnership();
    try {
      return await configure(options, present, grant, spec, reportApps);
    } finally {
      release?.();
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
      "Could not complete the managed installation.",
      "Check ~/.brain and run connect again.",
    );
    return EXIT_CODE.FAILURE;
  }
}

async function configure(
  options: ConnectOptions,
  present: ClientTarget[],
  grant: VerifiedGrant | Preview,
  spec: ServerSpec,
  reportApps: BrowserHandoff["reportApps"] | undefined,
): Promise<ExitCode> {
  let managed:
    | { ownership: InstallOwnership; namespace: string; spaceId: string }
    | undefined;
  if (!options.dryRun) {
    try {
      if (grant.spaceId === undefined) throw new Error("Missing verified workspace");
      const ownership = new InstallOwnership();
      ownership.prepare();
      managed = { ownership, namespace: grant.namespace, spaceId: grant.spaceId };
    } catch {
      problem(
        "Could not save installation ownership.",
        "Check ~/.brain and run connect again.",
      );
      return EXIT_CODE.FAILURE;
    }
  }
  const ownership = managed?.ownership;
  const issuer = issuerOf(options.backendUrl);
  const credential = credentialIdentity(issuer, grant.apiKey);
  section(options.dryRun ? "would configure" : "configuration");
  const outcomes: Outcome[] = present.map((target) => {
    if (!managed) return installForConnect(target, spec, true);
    const { ownership, namespace, spaceId } = managed;
    try {
      const location = serverLocation(target);
      const observe = (intent: NativeIntent) => observeInstall(target, intent);
      const recover = () => ownership.recover(target.id, location, observe);
      const { installation: previous, partial } = recover();
      if (partial && previous) {
        return {
          client: target,
          status: "failed",
          detail:
            "An interrupted Claude install is available for cleanup. Run disconnect, then reconnect.",
        };
      }
      const current = serverIdentity(target, previous?.server);
      if (
        (previous && previous.location !== location) ||
        (current !== undefined && current !== (partial?.server ?? previous?.server))
      ) {
        return {
          client: target,
          status: "failed",
          detail: "An existing Brain entry has no matching ownership record.",
        };
      }
      const installation = {
        client: target.id,
        issuer,
        namespace,
        spaceId,
        credential,
        origin:
          options.apiKey !== undefined ||
          (previous?.credential === credential && previous.origin === "supplied")
            ? ("supplied" as const)
            : ("handoff" as const),
        location,
        revoked: false,
      };
      let intended: NativeIntent | undefined;
      const checkpoint = (intent: NativeIntent) => {
        if (
          !intended &&
          intent.before !== (current ?? null) &&
          (intent.refreshOwner === undefined || intent.refreshOwner !== current)
        ) {
          throw new InstallRecoveryError(
            intent.stage,
            "The native entry changed before installation.",
          );
        }
        ownership.checkpoint(installation, intent, intended, partial, observe);
        intended = intent;
      };
      let outcome: Outcome;
      if (target.writer.kind === "plugin") {
        outcome = installForConnect(target, spec, false, checkpoint);
      } else {
        const plan = fileInstallIntent(target, spec, current ?? null);
        if (plan.kind === "failed")
          return { client: target, status: "failed", detail: plan.detail };
        checkpoint(plan.intent);
        outcome = installForConnect(target, spec, false);
      }
      if (outcome.status !== "configured") return outcome;
      if (!recover().completed) {
        throw new InstallRecoveryError(
          intended?.stage ?? NATIVE_STAGE.CONFIGURATION,
          "Could not verify the configured server. Preserved the installation.",
        );
      }
      return outcome;
    } catch (error) {
      return {
        client: target,
        status: "failed",
        detail:
          error instanceof InstallRecoveryError
            ? error.message
            : "Could not establish installation ownership.",
      };
    }
  });
  const artifactFailures = new Set<ClientTarget>();
  function reportArtifact(
    clients: ClientTarget[],
    status: ReturnType<typeof installInstructions>["status"],
    piece: string,
    detail: string,
  ): void {
    if (status === "failed") {
      for (const client of clients) artifactFailures.add(client);
    }
    item(
      status === "failed" ? "fail" : status === "skipped" ? "skip" : "ok",
      `${clients.map((client) => client.label).join(", ")} — ${piece}`,
      detail,
    );
  }

  function ownArtifact(
    kind: Artifact["kind"],
    path: string,
    clients: ClientTarget[],
    created: boolean,
  ): void {
    if (!ownership || clients.length === 0) return;
    try {
      ownership.recordArtifact(
        kind,
        path,
        clients.map((client) => client.id),
        created,
      );
    } catch {
      reportArtifact(clients, "failed", `${kind} ownership`, `Could not record ${path}.`);
    }
  }

  const recipients = options.dryRun
    ? present
    : outcomes
        .filter((outcome) => outcome.status === "configured")
        .map((outcome) => outcome.client);
  for (const dir of skillDirs(recipients)) {
    const clients = recipients.filter(
      (target) => target.skills.kind === "directory" && target.skills.path === dir,
    );
    for (const skill of installSkills(options.dryRun, [dir])) {
      if (skill.status === "installed" || skill.status === "updated") {
        ownArtifact("skill", skill.detail, clients, skill.status === "installed");
      }
      reportArtifact(clients, skill.status, `skills: ${skill.name}`, skill.detail);
    }
  }

  const instructions = recipients.map((client) => ({
    client,
    file: instructionsFile(client.id),
  }));
  const files = new Set(instructions.flatMap(({ file }) => file ?? []));
  for (const file of files) {
    const clients = instructions
      .filter((entry) => entry.file === file)
      .map((entry) => entry.client);
    const written = installInstructions(file, options.dryRun);
    if (!options.dryRun && written.status !== "failed") {
      ownArtifact("instructions", file, clients, written.status === "installed");
    }
    reportArtifact(clients, written.status, "instructions", written.detail);
  }

  // A client that takes skills only as uploads gets the archives built; the
  // upload is the one step left to the user, so it names the folder to drag from.
  const uploads = recipients.filter((client) => client.skills.kind === "upload");
  if (uploads.length > 0) {
    const archives = skillArchivesDir();
    const built = packageSkills(options.dryRun, archives);
    for (const archive of built) {
      if (!options.dryRun && archive.status !== "failed") {
        ownArtifact(
          "archive",
          join(archives, `${archive.name}.zip`),
          uploads,
          archive.status === "installed",
        );
      }
      reportArtifact(
        uploads,
        archive.status,
        `skills archive: ${archive.name}`,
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

  const failed: ClientTarget[] = [];
  const configured: ClientTarget[] = [];
  for (const { client, status, detail } of outcomes) {
    if (artifactFailures.has(client)) {
      failed.push(client);
      continue;
    }
    if (status === "failed") failed.push(client);
    if (status === "configured") configured.push(client);
    item(
      markOf(status),
      client.label,
      status === "configured" ? `installed — ${detail}` : detail,
    );
  }

  if (options.dryRun) {
    nextSteps("dry run", ["Nothing was written. Drop --dry-run to apply the above."]);
    return EXIT_CODE.SUCCESS;
  }

  if (reportApps) {
    try {
      await reportApps({
        configured: configured.map((client) => client.id),
        failed: failed.map((client) => client.id),
      });
    } catch {
      item("warn", "app report", "Could not send installation results to Brain.");
    }
  }
  if (configured.length > 0) {
    // The restart is the step people miss, so it is first and it names the
    // action for each client rather than saying "restart your clients" — a
    // server list is read at start-up, so a configured client that is already
    // running still knows nothing about Brain, and some of them pick the
    // change up with less than a restart.
    const steps = ["Pick up the new server:"];
    for (const client of configured) {
      steps.push(dim(`  ${client.label} — ${client.restart}`));
    }

    steps.push(
      "",
      "Then ask your agent:",
      dim('  "remember that I prefer pnpm over npm"'),
      dim('  "what do you remember about my tooling?"'),
      "",
      "To switch workspaces, run brain connect again and approve the new workspace.",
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
    return EXIT_CODE.FAILURE;
  }
  return EXIT_CODE.SUCCESS;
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
async function preview(options: ConnectOptions): Promise<Preview> {
  section("approve");
  say(`    ${dim("Skipped in a dry run: no approval request was opened.")}`);
  say(`    ${dim("Without --dry-run, your browser asks you to approve this machine.")}`);
  const announced = await deployment(options.backendUrl);
  return {
    apiKey: "",
    namespace: "",
    ...announced,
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
): Promise<BrowserHandoff | typeof EXIT_CODE.FAILURE> {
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
  say("    Choose your workspace in the browser and confirm the code below.");
  say("    Approval sends this machine a key for that workspace.");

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
      return EXIT_CODE.FAILURE;
    case "denied":
      problem(
        "Declined in the browser.",
        "No key was created and no app configuration changed.",
      );
      return EXIT_CODE.FAILURE;
    case "expired":
      problem(
        "That request expired before it was approved.",
        "Requests are good for a few minutes. Run connect again.",
      );
      return EXIT_CODE.FAILURE;
    default:
      problem(
        "The request could not be completed.",
        "Nothing was configured. Run connect again.",
      );
      return EXIT_CODE.FAILURE;
  }

  try {
    return {
      grant: await client.claim(session),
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
export function specFor(
  grant: ConnectGrant | Preview,
  options: ConnectOptions,
): ServerSpec {
  const { space } = grant;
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

/** Resolve the workspace for a headless install from the supplied credential. */
async function directGrant(
  options: ConnectOptions,
): Promise<VerifiedGrant | typeof EXIT_CODE.FAILURE> {
  const apiKey = options.apiKey;
  if (!apiKey || !/^[!-~]+$/.test(apiKey)) {
    problem(
      "Invalid supplied key.",
      "Provide the key through --key-stdin or BRAIN_MCP_API_KEY.",
    );
    return EXIT_CODE.FAILURE;
  }
  const announced = await deployment(options.backendUrl);
  const spinner = waiting("checking the key…");
  const identity = await whoami(options.backendUrl, apiKey);
  spinner.stop();

  if (identity.kind === "refused") {
    problem(
      "That key was refused.",
      "The backend does not recognise it, or it has been revoked. Mint a replacement in the dashboard — nothing on this machine was changed.",
    );
    return EXIT_CODE.FAILURE;
  }
  if (identity.kind === "unreachable") {
    problem(
      `Could not reach ${options.backendUrl} to check the key.`,
      `${identity.detail}. Check the backend and try again.`,
    );
    return EXIT_CODE.FAILURE;
  }
  if (options.namespace !== undefined && options.namespace !== identity.namespace) {
    problem(
      "The supplied key belongs to a different namespace.",
      "Use a key for the intended workspace.",
    );
    return EXIT_CODE.FAILURE;
  }
  if (!identity.space) {
    problem(
      "The supplied key resolved to no space.",
      "Use a space-scoped key or approve a workspace in the browser.",
    );
    return EXIT_CODE.FAILURE;
  }
  if (!identity.spaceId) {
    problem(
      "The supplied key resolved to no immutable space ID.",
      "Check the issuing backend and try again.",
    );
    return EXIT_CODE.FAILURE;
  }
  return {
    apiKey,
    namespace: identity.namespace,
    spaceId: identity.spaceId,
    space: identity.space,
    ...announced,
  };
}

/** Read the advertised deployment. A backend without connect serves local stdio. */
async function deployment(backendUrl: string) {
  let response: Response;
  try {
    response = await fetchFromCli(
      globalThis.fetch,
      `${backendUrl}/v1/connect/config`,
      {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(5_000),
        redirect: "error",
      },
      5_000,
    );
  } catch {
    throw new ConnectError("transport", "Could not read Brain deployment configuration.");
  }
  if (response.status === 404 || response.status === 501) {
    await response.body?.cancel();
    return { backendUrl, mcpUrl: undefined };
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new ConnectError(
      "server",
      `Brain deployment configuration returned HTTP ${response.status}.`,
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new ConnectError("malformed", "Invalid deployment configuration.");
  }
  return parseDeployment(body);
}

/** What `whoami` had to say about a key. */
type Identity =
  | {
      kind: "ok";
      namespace: string;
      space: string | undefined;
      spaceId: string | undefined;
    }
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
        headers: {
          authorization: `Bearer ${apiKey}`,
          accept: "application/json",
        },
        signal: controller.signal,
        redirect: "error",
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
    if (!namespace || namespace.trim() !== namespace) {
      return { kind: "unreachable", detail: "it answered without a namespace" };
    }
    // `space` is the space's slug, or its id when it has no slug: either one
    // addresses it in `X-Brain-Space`.
    const space = readString(body, "space");
    const spaceId = readString(body, "space_id");
    return {
      kind: "ok",
      namespace,
      space: space?.trim(),
      spaceId: spaceId && spaceId.trim() === spaceId ? spaceId : undefined,
    };
  } catch {
    if (controller.signal.aborted) {
      return { kind: "unreachable", detail: "it did not answer within 15s" };
    }
    return {
      kind: "unreachable",
      detail: "the identity request failed",
    };
  } finally {
    clearTimeout(deadline);
  }
}

/** One string field out of a body whose shape is the server's to choose. */
function readString(body: unknown, field: string): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const value = (body as Record<string, unknown>)[field];
  return typeof value === "string" && /^[ -~]+$/.test(value) ? value : undefined;
}

/** Print a failure and return the exit code. */
function fail(err: unknown): typeof EXIT_CODE.FAILURE {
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
  return EXIT_CODE.FAILURE;
}
