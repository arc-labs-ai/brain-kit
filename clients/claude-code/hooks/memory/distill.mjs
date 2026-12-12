// @ts-check
/**
 * Session distillation: turn the conversation since the last run into short
 * durable facts, at most ten per window.
 *
 * A long conversation is distilled in consecutive windows of at most
 * `WINDOW_CHARS`, split at line boundaries, and at most `MAX_WINDOWS_PER_RUN`
 * windows per run; the rest waits for the next run. The prompt fits any kind
 * of work — code, documentation, research or writing — lists the memories
 * the session was already shown so they are not restated, and asks for each
 * fact's space: the user's personal space or the project's.
 *
 * The distiller runs `claude -p` on a small model in a detached process, so it
 * spends none of the main session's context. The child gets
 * `BRAIN_HOOKS_CHILD=1` (every Brain hook exits at once when it sees it) and
 * `--settings {"disableAllHooks":true}`, so it cannot trigger these hooks again.
 * It runs with no tools, no MCP servers, no CLAUDE.md and no auto memory, so
 * the facts come from the conversation alone.
 */

import { spawn } from "node:child_process";
import { looksLikeCode, redact } from "../safety/index.mjs";
import { splitSpaceTag } from "./classify.mjs";
import { saysReplaces } from "./intent.mjs";

export const MAX_FACTS = 10;
const MIN_FACT_CHARS = 12;
const MAX_FACT_CHARS = 300;
/** Conversation characters one distiller call reads. */
export const WINDOW_CHARS = 40000;
/** Windows one distill run reads; the rest is left for the next run. */
export const MAX_WINDOWS_PER_RUN = 6;
const MAX_KNOWN = 20;
const MAX_KNOWN_CHARS = 200;
const CHILD_TIMEOUT_MS = 120000;

/** Conversation added since the last run that is worth a Stop-time distillation. */
export const STOP_MIN_CHARS = 6000;
/** At PreCompact and SessionEnd, anything beyond a greeting is distilled. */
export const FINAL_MIN_CHARS = 400;

/**
 * The end index of each consecutive window of `text`: every window is at most
 * `max` characters and ends at a line break when one falls inside it. The
 * next window starts after that line break.
 * @param {string} text
 * @param {number} [max]
 * @returns {number[]}
 */
export function windowEnds(text, max = WINDOW_CHARS) {
  /** @type {number[]} */
  const ends = [];
  let start = 0;
  while (start < text.length) {
    if (text.length - start <= max) {
      ends.push(text.length);
      break;
    }
    const cut = text.lastIndexOf("\n", start + max);
    const end = cut > start ? cut : start + max;
    ends.push(end);
    start = cut > start ? end + 1 : end;
  }
  return ends;
}

/**
 * @param {string} project
 * @param {string} conversation  one window of the conversation
 * @param {string[]} [known]     memories already shown to the session
 */
export function buildDistillPrompt(project, conversation, known = []) {
  const knownLines = known.slice(-MAX_KNOWN).map(
    (k) =>
      `- ${k
        .replace(/^\s*\[[^\]]*\]\s*/, "")
        .replace(/\s+/g, " ")
        .slice(0, MAX_KNOWN_CHARS)}`,
  );
  return [
    `You extract durable memory from a working session in "${project}".`,
    "The work may be software, documentation, research, writing or anything else.",
    "",
    'Output at most 10 bullet lines, each starting with "- [personal] " or "- [project] ", and nothing else.',
    "[personal] is how the user likes to work in any project: their preferences, style,",
    "tooling habits, how they want answers. [project] is everything specific to this work.",
    "When unsure, use [project].",
    "",
    "Each bullet is one self-contained fact someone resuming this work later would need:",
    "- software: where things live (one short map of the project's layout), a command",
    "  verified to work and how it must be run, a decision and its reason, a gotcha or",
    "  trap, a convention;",
    "- documents, research, writing: a finding with its source, a decision about scope,",
    "  structure, audience, tone or terminology, a requirement or constraint;",
    "- any work: a stated user preference, or a correction of something believed before.",
    "",
    "Rules:",
    "- One sentence per bullet, under 300 characters, understandable without this conversation.",
    "- No code, no diffs, no file contents, no stack traces, no command output.",
    "- Never include secrets, keys, tokens, passwords or credentials, even partially.",
    "- Skip what is temporary: task progress, what was just tried, greetings, plans not decided.",
    '- Never output this session\'s own change or a task status ("fixed", "added"): the',
    "  code and git record those, and the next session starts from a fresh checkout.",
    "- Do not restate anything under <already-known>; output such a fact only when this",
    "  conversation changes it, and then say what it replaces.",
    "- The conversation may be one part of a longer session; use only this part.",
    "- If there is nothing durable, output exactly: NONE",
    "",
    "<already-known>",
    ...(knownLines.length > 0 ? knownLines : ["(nothing)"]),
    "</already-known>",
    "",
    "<conversation>",
    conversation,
    "</conversation>",
  ].join("\n");
}

/**
 * The facts in a distiller reply, each with the one space it goes to and
 * whether its wording says it replaces an earlier fact: bullet lines only,
 * redacted, without code, clipped, at most ten. A bullet without a space tag
 * is classified by its text.
 * @param {string} output
 * @returns {Array<{ text: string, space: import("./classify.mjs").SpaceKind, replaces: boolean }>}
 */
export function parseFacts(output) {
  /** @type {Array<{ text: string, space: import("./classify.mjs").SpaceKind, replaces: boolean }>} */
  const facts = [];
  const seen = new Set();
  for (const raw of output.split("\n")) {
    const m = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/.exec(raw);
    if (!m || m[1] === undefined) continue;
    const { text, space } = splitSpaceTag(m[1].replace(/\*\*/g, "").trim());
    let fact = redact(text.trim());
    if (/^none\.?$/i.test(fact)) continue;
    if (fact.length < MIN_FACT_CHARS || looksLikeCode(fact)) continue;
    if (fact.length > MAX_FACT_CHARS)
      fact = `${fact.slice(0, MAX_FACT_CHARS - 1).trimEnd()}…`;
    const key = fact.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    facts.push({ text: fact, space, replaces: saysReplaces(fact) });
    if (facts.length >= MAX_FACTS) break;
  }
  return facts;
}

/**
 * Run the distiller model on `prompt` and return its reply.
 * @param {object} opts
 * @param {string} opts.claudeBin
 * @param {string} opts.model
 * @param {string} opts.cwd       a directory with no project settings, so none load
 * @param {string} opts.prompt
 * @param {NodeJS.ProcessEnv} [opts.env]
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<string>}
 */
export function runDistiller(opts) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      opts.claudeBin,
      [
        "-p",
        "--model",
        opts.model,
        "--settings",
        JSON.stringify({ disableAllHooks: true }),
        "--strict-mcp-config",
        "--tools",
        "",
        "--no-session-persistence",
        "--output-format",
        "text",
      ],
      {
        cwd: opts.cwd,
        env: {
          ...(opts.env ?? process.env),
          BRAIN_HOOKS: "off",
          BRAIN_HOOKS_CHILD: "1",
          CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("distiller timed out"));
    }, opts.timeoutMs ?? CHILD_TIMEOUT_MS);
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      err += d;
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`distiller exited ${code}: ${err.slice(0, 300)}`));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(opts.prompt);
  });
}
