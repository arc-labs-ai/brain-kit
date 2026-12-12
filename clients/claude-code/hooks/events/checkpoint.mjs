// @ts-check
/**
 * Stop, PreCompact and SessionEnd: queue the session for a detached distiller
 * and return at once with no output.
 *
 * The distiller first retries the facts queued while Brain was unavailable.
 * It then reads the conversation added since its last run, in windows. For
 * each window it asks a small model for durable facts, sends each fact to one
 * space (the project's or the user's personal space), and stores it unless
 * it is already there or only echoes what the session was shown. Progress is
 * recorded after every window, and the transcript offset moves past the
 * conversation only once every window in it is distilled and each of its
 * facts is stored, deliberately skipped, or queued for retry. Stop distils
 * only after enough new conversation; PreCompact and SessionEnd distil
 * whatever is left. One distiller runs per session at a time.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FINAL_MIN_CHARS,
  MAX_WINDOWS_PER_RUN,
  STOP_MIN_CHARS,
  buildDistillPrompt,
  captureFacts,
  distilledPrefix,
  loadNotes,
  noteProgress,
  parseFacts,
  pruneNotes,
  retryQueued,
  runDistiller,
  windowEnds,
} from "../memory/index.mjs";
import {
  acquireLock,
  loadState,
  readTranscriptDelta,
  saveState,
} from "../runtime/index.mjs";
import { redact } from "../safety/index.mjs";
import { client, scopeOf } from "./context.mjs";

const DISTILL_STORE_TIMEOUT_MS = 20000;

/**
 * Stop, PreCompact and SessionEnd: hand the session to a detached distiller
 * and return at once. PreCompact and SessionEnd distil whatever is left;
 * Stop only once enough new conversation has accumulated.
 * @param {import("./context.mjs").HookInput} input
 * @param {import("./context.mjs").Deps} deps
 * @param {boolean} final
 */
export function onSessionCheckpoint(input, deps, final) {
  if (!deps.cfg.distill || !input.transcript_path || !input.session_id) return "";
  const jobs = join(deps.cfg.dataDir, "jobs");
  mkdirSync(jobs, { recursive: true });
  const jobPath = join(jobs, `${process.pid}-${deps.now?.() ?? Date.now()}.json`);
  const job = {
    session_id: input.session_id,
    transcript_path: input.transcript_path,
    cwd: input.cwd,
    project_dir: (deps.env ?? process.env).CLAUDE_PROJECT_DIR,
    final,
  };
  writeFileSync(jobPath, JSON.stringify(job), { mode: 0o600 });
  (deps.startWorker ?? startDetachedWorker)(jobPath);
  deps.log.debug("distill job queued", { final });
  return "";
}

/** @param {string} jobPath */
function startDetachedWorker(jobPath) {
  const script = fileURLToPath(new URL("../brain-hook.mjs", import.meta.url));
  const child = spawn(process.execPath, [script, "distill-worker", jobPath], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();
}

/**
 * The ledger and queue identity of each space a session writes to: the
 * project by its registry entry (which stays the same once its space is
 * created) or else its slug or folder; no project target outside a project.
 * Under a space key both are the one space the key is bound to.
 * @param {import("./context.mjs").SessionScope} scope
 * @returns {Record<import("../memory/index.mjs").SpaceKind, string | undefined>}
 */
export function targetsOf(scope) {
  const p = scope.project;
  if (p.source === "key") {
    const one = `space:${scope.personal}`;
    return { project: one, personal: one };
  }
  const id = p.kind === "project" ? (p.registryKey ?? p.space ?? p.root) : undefined;
  return {
    project: id === undefined ? undefined : `project:${id}`,
    personal: `personal:${scope.personal}`,
  };
}

/**
 * The detached distiller: retry queued facts, then distil the new
 * conversation window by window and capture each window's facts.
 * @param {string} jobPath
 * @param {import("./context.mjs").Deps} deps
 */
export async function runDistillJob(jobPath, deps) {
  /** @type {{ session_id: string, transcript_path: string, cwd?: string, project_dir?: string, final: boolean }} */
  const job = JSON.parse(readFileSync(jobPath, "utf8"));
  try {
    unlinkSync(jobPath);
  } catch {
    // Already removed.
  }
  if (!existsSync(job.transcript_path)) {
    deps.log.debug("distill skipped: the session kept no transcript");
    return;
  }
  const now = deps.now?.() ?? Date.now();
  const release = acquireLock(deps.cfg.dataDir, job.session_id, now);
  if (!release) {
    deps.log.debug("distill skipped: another distiller holds the session");
    return;
  }
  try {
    const input = { session_id: job.session_id, cwd: job.cwd };
    /** @type {import("./context.mjs").Deps} */
    const jobDeps = {
      ...deps,
      env: { ...(deps.env ?? process.env), CLAUDE_PROJECT_DIR: job.project_dir ?? "" },
    };
    const scope = scopeOf(input, jobDeps);
    const dataDir = deps.cfg.dataDir;
    pruneNotes(dataDir, now);
    const notes = loadNotes(dataDir, job.session_id);
    const ctx = {
      dataDir,
      targets: targetsOf(scope),
      now,
      recalled: notes.recalled,
      log: deps.log,
    };

    const retried = await retryQueued(
      client(jobDeps, DISTILL_STORE_TIMEOUT_MS, input),
      ctx,
    );
    if (retried.length > 0) deps.log.debug("queued facts retried", tally(retried));

    const state = loadState(dataDir, job.session_id);
    const offset = state.transcriptOffset;
    const delta = readTranscriptDelta(job.transcript_path, offset);
    const done = distilledPrefix(notes, offset, delta.text);
    const rest = delta.text.slice(done);
    const minChars = job.final ? FINAL_MIN_CHARS : STOP_MIN_CHARS;
    if (rest.trim().length < minChars) {
      deps.log.debug("distill skipped: little new conversation", { chars: rest.length });
      return;
    }

    let consumed = 0;
    let windows = 0;
    for (const end of windowEnds(rest)) {
      if (windows >= MAX_WINDOWS_PER_RUN) break;
      const output = await (deps.distiller ?? runDistiller)({
        claudeBin: deps.cfg.claudeBin,
        model: deps.cfg.distillModel,
        cwd: dataDir,
        prompt: buildDistillPrompt(
          scope.project.label,
          redact(rest.slice(consumed, end)),
          notes.recalled.map((r) => r.text),
        ),
        env: deps.env,
      });
      const facts = parseFacts(output);
      const { results } = await captureFacts(
        client(jobDeps, DISTILL_STORE_TIMEOUT_MS, input),
        facts,
        ctx,
      );
      consumed = rest[end] === "\n" ? end + 1 : end;
      windows++;
      noteProgress(dataDir, job.session_id, offset, delta.text, done + consumed);
      deps.log.debug("distilled window", { window: windows, ...tally(results) });
    }

    if (consumed >= rest.length) {
      state.transcriptOffset = delta.nextOffset;
      noteProgress(dataDir, job.session_id, offset, delta.text, 0);
    }
    state.lastDistillAt = now;
    saveState(dataDir, job.session_id, state);
  } finally {
    release();
  }
}

/**
 * How many facts had each outcome.
 * @param {import("../memory/index.mjs").CaptureResult[]} results
 */
function tally(results) {
  /** @type {Record<string, number>} */
  const counts = { facts: results.length };
  for (const r of results) counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
  return counts;
}
