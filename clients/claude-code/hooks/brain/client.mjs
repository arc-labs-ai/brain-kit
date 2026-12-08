// @ts-check
/**
 * The Brain HTTP API, as far as the hooks use it: `POST /v1/recall`,
 * `POST /v1/memories` and `DELETE /v1/memories`.
 *
 * A client addresses two spaces: the session's project and the user's
 * personal space. Every call goes to exactly one of them, named by
 * `X-Brain-Space`, and carries the user as `X-Brain-Subject`. The key is a
 * namespace key, so the gateway creates a space on first use. A folder
 * outside git gets its project space the first time something is stored
 * there; until then project recall answers nothing without a call. Every call
 * shares one deadline.
 *
 * An unreachable Brain, a refused key, or no configured URL is recorded in
 * the session's health, and while that outage is being waited out calls fail
 * at once without touching the network. Every failure is thrown as a
 * `BrainError` for the caller to swallow.
 */

export class BrainError extends Error {
  /**
   * @param {string} message
   * @param {number} [status]
   * @param {string} [code]
   */
  constructor(message, status, code) {
    super(message);
    this.name = "BrainError";
    this.status = status;
    this.code = code;
  }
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
 * @property {(query: string, maxResults: number, opts?: SpaceOption) => Promise<RecallHit[]>} recall
 * @property {(text: string, idempotencyKey: string, opts?: SpaceOption) => Promise<StoreResult>} store
 * @property {(memoryId: string, opts?: SpaceOption) => Promise<void>} forget  a soft forget
 */

/** Gateway codes that mean the key cannot serve this plugin, with what to do. */
const REFUSALS = /** @type {Record<string, string>} */ ({
  "scope.space_forbidden":
    "the key is bound to one space; Claude Code needs a namespace key, which picks a space per project",
  "space.not_found":
    "the key may not create spaces; mint a namespace key with space:create",
  "space.limit_reached": "the namespace has reached its space limit",
});

/**
 * @param {unknown} e
 * @param {string} host
 * @returns {import("../runtime/index.mjs").Outage | undefined}
 */
function outageOf(e, host) {
  if (e instanceof BrainError) {
    if (e.code === "brain.unconfigured")
      return { kind: "unconfigured", detail: e.message };
    if (e.status === 401)
      return { kind: "refused", detail: `${host} rejected the API key` };
    const fix = e.code === undefined ? undefined : REFUSALS[e.code];
    if (fix) return { kind: "refused", detail: `${host}: ${fix}` };
    if (
      e.status === 502 ||
      e.status === 503 ||
      e.status === 504 ||
      e.code === "brain.not_json"
    ) {
      return { kind: "unreachable", detail: `${host} answered ${e.status}` };
    }
    return undefined;
  }
  // A call cut off by the deadline is a slow Brain, not an outage: it costs at
  // most the deadline and the next call tries again.
  const name = /** @type {{ name?: unknown }} */ (e)?.name;
  if (name === "TimeoutError" || name === "AbortError") return undefined;
  // fetch rejects with a TypeError when the connection fails.
  return { kind: "unreachable", detail: `${host} is not reachable` };
}

/**
 * @param {object} opts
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
  const doFetch = opts.fetchImpl ?? fetch;
  const signal = AbortSignal.timeout(opts.timeoutMs);
  const host = hostOf(opts.baseUrl);

  /**
   * @param {"POST" | "DELETE"} method
   * @param {string} path
   * @param {string} space
   * @param {unknown} body
   * @param {Record<string, string>} [extra]
   * @returns {Promise<any>}
   */
  async function send(method, path, space, body, extra = {}) {
    if (opts.baseUrl === "") {
      throw new BrainError("no Brain URL is configured", undefined, "brain.unconfigured");
    }
    const res = await doFetch(`${opts.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${opts.apiKey}`,
        accept: "application/json",
        "content-type": "application/json",
        "x-brain-space": space,
        "x-brain-subject": opts.subject,
        ...extra,
      },
      body: JSON.stringify(body),
      signal,
    });
    const raw = await res.text();
    /** @type {any} */
    let json;
    try {
      json = raw === "" ? {} : JSON.parse(raw);
    } catch {
      json = undefined;
    }
    if (res.ok) {
      if (json === undefined)
        throw new BrainError(
          `${path}: response is not JSON`,
          res.status,
          "brain.not_json",
        );
      return json;
    }
    // brain-edge answers `{ error: { code, message } }`; the hosted gateway
    // answers problem+json `{ code, detail, title }`.
    const err = json?.error ?? json;
    const message = [err?.message, err?.detail, err?.title].find(
      (m) => typeof m === "string",
    );
    throw new BrainError(
      `${path}: ${res.status} ${message ?? raw.slice(0, 200)}`,
      res.status,
      typeof err?.code === "string" ? err.code : undefined,
    );
  }

  /**
   * @param {"POST" | "DELETE"} method
   * @param {string} path
   * @param {string} space
   * @param {unknown} body
   * @param {Record<string, string>} [extra]
   */
  async function call(method, path, space, body, extra) {
    const waiting = opts.health?.blocked();
    if (waiting) {
      throw new BrainError(`skipped: ${waiting.detail}`, undefined, "brain.unavailable");
    }
    try {
      return await send(method, path, space, body, extra);
    } catch (e) {
      const outage = outageOf(e, host);
      if (outage) opts.health?.trip(outage);
      throw e;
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
      throw new BrainError("the session is in no project", undefined, "scope.no_project");
    }
    return claim ? opts.claimProjectSpace() : opts.projectSpace();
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
      if (choice === "project" && !opts.hasProject) return [];
      const space = target(choice, false);
      // A project that has stored nothing has no space to recall from.
      if (space === undefined) return [];
      const json = await call("POST", "/v1/recall", space, {
        query,
        max_results: maxResults,
      });
      const memories = Array.isArray(json?.memories) ? json.memories : [];
      return memories
        .filter(
          (/** @type {any} */ m) =>
            m &&
            (typeof m.memory_id === "string" || typeof m.memory_id === "number") &&
            typeof m.text === "string",
        )
        .map((/** @type {any} */ m) => ({
          memory_id: String(m.memory_id),
          text: m.text,
          similarity_score:
            typeof m.similarity_score === "number" ? m.similarity_score : undefined,
        }));
    },
    async store(text, idempotencyKey, o = {}) {
      const space = target(o.space ?? "project", true);
      if (space === undefined) {
        throw new BrainError("the project has no space", undefined, "scope.no_project");
      }
      const json = await call(
        "POST",
        "/v1/memories",
        space,
        { text },
        { "idempotency-key": idempotencyKey },
      );
      return {
        memory_id: String(json?.memory_id ?? ""),
        was_deduplicated: json?.was_deduplicated === true,
        space,
      };
    },
    async forget(memoryId, o = {}) {
      const space = target(o.space ?? "project", false);
      if (space === undefined) {
        throw new BrainError("the project has no space", undefined, "scope.no_project");
      }
      await call("DELETE", "/v1/memories", space, { memory_id: memoryId, hard: false });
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
