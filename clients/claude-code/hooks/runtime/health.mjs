// @ts-check
/**
 * Per-session Brain health under `<data>/health/`.
 *
 * After Brain is unreachable or refuses the key, hooks in the same session
 * skip Brain until the outage's retry time passes, so a down Brain costs one
 * deadline, not one per prompt. The user is told once per session.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** @param {string} s */
function sha256(s) {
  return createHash("sha256").update(s).digest("hex");
}

/** How long an unreachable Brain is skipped before it is tried again. */
const UNREACHABLE_RETRY_MS = 60 * 1000;
/** How long a refused key is skipped before it is tried again. */
const REFUSED_RETRY_MS = 10 * 60 * 1000;

/**
 * @typedef {object} Outage
 * @property {"unreachable" | "refused" | "unconfigured"} kind
 * @property {string} detail   what failed, without any secret
 */

/**
 * @typedef {object} SessionHealth
 * @property {() => Outage | undefined} blocked   the outage still being waited out
 * @property {(outage: Outage) => void} trip      record an outage
 * @property {() => Outage | undefined} takeNotice an outage the user has not been told about, once
 */

/** @param {string} sessionId */
function fileId(sessionId) {
  return /^[A-Za-z0-9-]{1,80}$/.test(sessionId)
    ? sessionId
    : sha256(sessionId).slice(0, 32);
}

/**
 * @param {string} dataDir
 * @param {string} sessionId
 * @param {() => number} [now]
 * @returns {SessionHealth}
 */
export function sessionHealth(dataDir, sessionId, now = Date.now) {
  const dir = join(dataDir, "health");
  const path = join(dir, `${fileId(sessionId)}.json`);

  /** @returns {{ outage?: Outage, until: number, notified: boolean }} */
  const read = () => {
    try {
      const raw = JSON.parse(readFileSync(path, "utf8"));
      const kind = raw?.outage?.kind;
      return {
        outage:
          kind === "unreachable" || kind === "refused" || kind === "unconfigured"
            ? { kind, detail: String(raw.outage.detail ?? "") }
            : undefined,
        until: Number(raw?.until) || 0,
        notified: raw?.notified === true,
      };
    } catch {
      return { until: 0, notified: false };
    }
  };

  /** @param {{ outage?: Outage, until: number, notified: boolean }} v */
  const write = (v) => {
    try {
      mkdirSync(dir, { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(v), { mode: 0o600 });
      renameSync(tmp, path);
    } catch {
      // Health is advisory; a hook never fails over it.
    }
  };

  return {
    blocked() {
      const v = read();
      return v.outage && now() < v.until ? v.outage : undefined;
    },
    trip(outage) {
      const v = read();
      const wait =
        outage.kind === "unreachable" ? UNREACHABLE_RETRY_MS : REFUSED_RETRY_MS;
      write({ outage, until: now() + wait, notified: v.notified });
    },
    takeNotice() {
      const v = read();
      if (!v.outage || v.notified) return undefined;
      write({ ...v, notified: true });
      return v.outage;
    },
  };
}
