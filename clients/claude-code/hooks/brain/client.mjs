// @ts-check
/**
 * Brain as the hooks use it — recall, store and a soft forget — through
 * `@brain-db/sdk`'s `BrainHttpClient`, bundled beside this file as
 * `sdk-http.mjs`.
 *
 * A client addresses two spaces: the session's project and the user's
 * personal space. Every call goes to exactly one of them, named by
 * `X-Brain-Space`, and carries the user as `X-Brain-Subject`. Under a space
 * key both are the space the key is bound to. Under a namespace key the
 * gateway creates a space on first use, and a folder outside git gets its
 * project space the first time something is stored there; until then project
 * recall answers nothing without a call. A client built with a `refusal` (the
 * key cannot reach this project's space) refuses every call with it, without
 * touching the network. Every call shares one deadline, passed to the SDK as
 * the call's abort signal.
 *
 * A busy Brain (503 or 429 with `Retry-After`) is not an outage: the call is
 * sent again after the server's wait, at most `MAX_ATTEMPTS` times and only
 * while the wait fits in the deadline. A call that stays busy fails with code
 * `brain.busy`, logged once per client, and the session's health is untouched.
 * The SDK's own retry is off, so this is the only resend.
 *
 * An unreachable Brain, a refused key, or no configured URL or key is recorded
 * in the session's health, and while that outage is being waited out calls
 * fail at once without touching the network. Every failure is thrown as a
 * `BrainHttpError` for the caller to swallow.
 */

import { BrainHttpClient, BrainHttpError, NO_HTTP_RETRY } from "./sdk-http.mjs";

/** How many times one call is sent while Brain answers that it is busy. */
const MAX_ATTEMPTS = 3;
/** The least deadline a resent call must have left once its wait is over. */
const RESEND_RESERVE_MS = 100;

/**
 * Whether `e` is Brain saying it is busy for now: 503 or 429 with a
 * `Retry-After`.
 * @param {unknown} e
 * @returns {e is BrainHttpError & { retryAfterMs: number }}
 */
function isBusy(e) {
  return (
    e instanceof BrainHttpError &&
    (e.status === 503 || e.status === 429) &&
    e.retryAfterMs !== undefined
  );
}

/**
 * Whether `e` is a call cut off by the client's deadline.
 * @param {unknown} e
 */
function isCutOff(e) {
  return e instanceof BrainHttpError && e.code === "aborted";
}

/**
 * Wait `ms`, or less when `signal` aborts first.
 * @param {number} ms
 * @param {AbortSignal} signal
 * @returns {Promise<void>}
 */
function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** @typedef {"project" | "personal"} SpaceChoice */

/**
 * @typedef {object} SpaceOption
 * @property {SpaceChoice} [space]   which space the call addresses; "project" when omitted
 */

/**
 * @typedef {object} RecallHit
 * @property {string} memory_id
 * @property {string} text
 * @property {number} [similarity_score]
 */

/**
 * @typedef {object} RecallResult
 * @property {RecallHit[]} hits
 * @property {string} [degraded]  the part of the read pipeline Brain answered without, as the SDK names it
 */

/**
 * @typedef {object} StoreResult
 * @property {string} memory_id
 * @property {boolean} was_deduplicated
 * @property {string} space          the slug the memory was stored in
 */

/**
 * @typedef {object} BrainSpaces
 * @property {string | undefined} project  undefined for no project, or a folder that has stored nothing yet
 * @property {string} personal
 * @property {boolean} hasProject          false in home, `/` and temp folders
 */

/**
 * @typedef {object} BrainClient
 * @property {() => BrainSpaces} spaces
 * @property {(query: string, maxResults: number, opts?: SpaceOption) => Promise<RecallResult>} recall
 * @property {(text: string, idempotencyKey: string, opts?: SpaceOption) => Promise<StoreResult>} store
 * @property {(memoryId: string, opts?: SpaceOption) => Promise<void>} forget  a soft forget; a memory already absent is not an error
 */

/** Gateway codes that mean the key cannot serve this plugin, with what to do. */
const REFUSALS = /** @type {Record<string, string>} */ ({
  "scope.space_forbidden":
    "the key is bound to one space; set the plugin's brain_space option to that space (`npx @brain-db/cli connect` does)",
  "space.not_found":
    "this project's space does not exist and the key may not create it; set the plugin's brain_space option to a space the key reaches",
  "space.limit_reached": "the namespace has reached its space limit",
});

/** The code of a call refused because the key cannot reach the project's space. */
const UNREACHABLE_SPACE = "scope.space_unreachable";

/**
 * @param {unknown} e
 * @param {string} host
 * @returns {import("../runtime/index.mjs").Outage | undefined}
 */
function outageOf(e, host) {
  if (e instanceof BrainHttpError) {
    if (e.code === "brain.unconfigured")
      return { kind: "unconfigured", detail: e.message };
    if (e.code === UNREACHABLE_SPACE) return { kind: "refused", detail: e.message };
    if (e.status === 401)
      return { kind: "refused", detail: `${host} rejected the API key` };
    const fix = REFUSALS[e.code];
    if (fix) return { kind: "refused", detail: `${host}: ${fix}` };
    if (e.code === "transport") {
      return { kind: "unreachable", detail: `${host} is not reachable` };
    }
    if (e.status === 502 || e.status === 503 || e.status === 504) {
      return { kind: "unreachable", detail: `${host} answered ${e.status}` };
    }
    // A call cut off by the deadline is a slow Brain, not an outage: it costs
    // at most the deadline and the next call tries again. A refused request
    // value (`config`) is this call's fault, not Brain's.
    return undefined;
  }
  // A success whose body is not JSON: something other than Brain answered.
  return { kind: "unreachable", detail: `${host} did not answer as Brain` };
}

/**
 * @param {object} opts
 * @param {string} [opts.refusal]               why the key cannot reach this project's space
 * @param {string} opts.baseUrl                 "" when no Brain is configured
 * @param {string} opts.apiKey
 * @param {string} opts.subject                 the `X-Brain-Subject` user id
 * @param {string} opts.personalSpace           the user's personal slug
 * @param {boolean} opts.hasProject             false when the session is in no project
 * @param {() => string | undefined} opts.projectSpace  the project slug, or undefined while it has none
 * @param {() => string | undefined} opts.claimProjectSpace  the project slug, created if it has none
 * @param {number} opts.timeoutMs               one deadline for everything this client does
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {import("../runtime/index.mjs").Logger} [opts.log]
 * @param {import("../runtime/index.mjs").SessionHealth} [opts.health]
 * @returns {BrainClient}
 */
export function createBrainClient(opts) {
  const signal = AbortSignal.timeout(opts.timeoutMs);
  const deadline = Date.now() + opts.timeoutMs;
  const host = hostOf(opts.baseUrl);
  let busyLogged = false;
  /** @type {BrainHttpClient | undefined} */
  let http;

  /**
   * The SDK client addressing `space`. Built on first use, so a missing URL or
   * key, or a subject the SDK refuses, fails the call rather than the hook.
   * @param {string} space
   */
  function inSpace(space) {
    if (opts.baseUrl === "" || opts.apiKey === "") {
      throw new BrainHttpError(
        0,
        "brain.unconfigured",
        `no Brain ${opts.baseUrl === "" ? "URL" : "API key"} is configured`,
      );
    }
    http ??= new BrainHttpClient({
      baseUrl: opts.baseUrl,
      apiKey: opts.apiKey,
      subject: opts.subject,
      retry: NO_HTTP_RETRY,
      fetch: opts.fetchImpl,
    });
    return http.withSpace(space);
  }

  /**
   * Run `send` under the session's health and the busy policy.
   * @template T
   * @param {string} path   the route, for the log
   * @param {(signal: AbortSignal) => Promise<T>} send
   * @returns {Promise<T>}
   */
  async function call(path, send) {
    const waiting = opts.health?.blocked();
    if (waiting) {
      throw new BrainHttpError(0, "brain.unavailable", `skipped: ${waiting.detail}`);
    }
    if (opts.refusal !== undefined) {
      const refused = new BrainHttpError(0, UNREACHABLE_SPACE, opts.refusal);
      opts.health?.trip({ kind: "refused", detail: opts.refusal });
      throw refused;
    }
    /** @type {(BrainHttpError & { retryAfterMs: number }) | undefined} */
    let busy;
    for (let attempt = 1; ; attempt++) {
      try {
        return await send(signal);
      } catch (e) {
        // A resend the deadline cuts off ends the same way as a call that
        // stays busy: skipped for this hook run.
        const last = isBusy(e) ? e : isCutOff(e) ? busy : undefined;
        if (last !== undefined) {
          busy = last;
          const wait = last.retryAfterMs;
          const left = deadline - Date.now();
          if (last === e && attempt < MAX_ATTEMPTS && wait + RESEND_RESERVE_MS <= left) {
            opts.log?.debug("brain busy; resending", {
              path,
              status: last.status,
              attempt,
              wait_ms: wait,
            });
            await sleep(wait, signal);
            continue;
          }
          if (!busyLogged) {
            busyLogged = true;
            opts.log?.error("brain busy; skipped for this hook run", {
              path,
              status: last.status,
              attempts: attempt,
              retry_after_ms: wait,
              left_ms: Math.max(0, left),
            });
          }
          throw new BrainHttpError(
            last.status,
            "brain.busy",
            `${path}: Brain is busy (${last.status}) after ${attempt} attempt${attempt === 1 ? "" : "s"}`,
          );
        }
        const outage = outageOf(e, host);
        if (outage) opts.health?.trip(outage);
        throw e;
      }
    }
  }

  /**
   * The slug a call to `choice` goes to; a store claims a project space.
   * @param {SpaceChoice} choice
   * @param {boolean} claim
   */
  function target(choice, claim) {
    if (choice === "personal") return opts.personalSpace;
    if (!opts.hasProject) {
      throw new BrainHttpError(0, "scope.no_project", "the session is in no project");
    }
    return claim ? opts.claimProjectSpace() : opts.projectSpace();
  }

  /** @param {string | undefined} space */
  function claimed(space) {
    if (space === undefined) {
      throw new BrainHttpError(0, "scope.no_project", "the project has no space");
    }
    return space;
  }

  return {
    spaces() {
      return {
        project: opts.hasProject ? opts.projectSpace() : undefined,
        personal: opts.personalSpace,
        hasProject: opts.hasProject,
      };
    },
    async recall(query, maxResults, o = {}) {
      const choice = o.space ?? "project";
      if (choice === "project" && !opts.hasProject) return { hits: [] };
      const space = target(choice, false);
      // A project that has stored nothing has no space to recall from.
      if (space === undefined) return { hits: [] };
      const result = await call("/v1/recall", (signal) =>
        inSpace(space).recall({ query, maxResults }, { signal }),
      );
      const memories = Array.isArray(result?.memories) ? result.memories : [];
      const hits = memories
        .filter(
          (m) =>
            m &&
            (typeof m.memoryId === "string" || typeof m.memoryId === "bigint") &&
            typeof m.text === "string",
        )
        .map((m) => ({
          memory_id: String(m.memoryId),
          text: m.text,
          similarity_score:
            typeof m.similarityScore === "number" ? m.similarityScore : undefined,
        }));
      return typeof result?.degraded === "string"
        ? { hits, degraded: result.degraded }
        : { hits };
    },
    async store(text, idempotencyKey, o = {}) {
      const space = claimed(target(o.space ?? "project", true));
      const result = await call("/v1/memories", (signal) =>
        inSpace(space).withIdempotencyKey(idempotencyKey).encode({ text }, { signal }),
      );
      return {
        memory_id: String(result?.memoryId ?? ""),
        was_deduplicated: result?.wasDeduplicated === true,
        space,
      };
    },
    async forget(memoryId, o = {}) {
      const space = claimed(target(o.space ?? "project", false));
      try {
        await call("/v1/memories", (signal) =>
          inSpace(space).forget({ memoryId, hard: false }, { signal }),
        );
      } catch (e) {
        // Forgetting a memory the space does not hold answers 404: it is
        // already absent. A missing space is a refusal, not an absent memory.
        if (
          e instanceof BrainHttpError &&
          e.status === 404 &&
          e.code !== "space.not_found"
        ) {
          return;
        }
        throw e;
      }
    },
  };
}

/** @param {string} url */
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url || "Brain";
  }
}
