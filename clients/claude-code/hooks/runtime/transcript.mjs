// @ts-check
/**
 * Reading the conversation out of a Claude Code transcript.
 *
 * The transcript is JSON Lines. Only the conversation is kept: user prompts
 * and Claude's prose replies. Tool calls, tool results, thinking and
 * system-injected text are skipped — they are where code and raw output live.
 * The line format is Claude Code's own and is not a documented contract, so
 * anything unrecognised is ignored rather than failing the read.
 */

import { closeSync, openSync, readSync, statSync } from "node:fs";

const MAX_READ_BYTES = 8 * 1024 * 1024;
const MAX_MESSAGE_CHARS = 2000;

/**
 * @param {unknown} content
 * @returns {string}
 */
function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (b) =>
        b && typeof b === "object" && b.type === "text" && typeof b.text === "string",
    )
    .map((b) => b.text)
    .join("\n");
}

/** @param {string} text */
function stripInjected(text) {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<(command-[a-z-]+|local-command-[a-z-]+)>[\s\S]*?<\/\1>/g, "")
    .trim();
}

/**
 * Turn transcript lines into "User: … / Assistant: …" turns.
 * @param {string[]} lines
 * @returns {string[]}
 */
function conversationTurns(lines) {
  /** @type {string[]} */
  const turns = [];
  for (const line of lines) {
    /** @type {any} */
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || entry.isMeta === true || entry.isSidechain === true) continue;
    const role = entry.type;
    if (role !== "user" && role !== "assistant") continue;
    const text = stripInjected(textOf(entry.message?.content));
    if (text === "" || text.startsWith("<")) continue;
    const clipped =
      text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}…` : text;
    turns.push(`${role === "user" ? "User" : "Assistant"}: ${clipped}`);
  }
  return turns;
}

/**
 * The conversation added to the transcript since `offset`, up to the last
 * complete line.
 * @param {string} path
 * @param {number} offset
 * @returns {{ text: string, nextOffset: number }}
 */
export function readTranscriptDelta(path, offset) {
  const size = statSync(path).size;
  // A transcript that shrank was rewritten; start over.
  let start = offset > size ? 0 : offset;
  if (size - start > MAX_READ_BYTES) start = size - MAX_READ_BYTES;
  const length = size - start;
  if (length <= 0) return { text: "", nextOffset: start };
  const buf = Buffer.alloc(length);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, length, start);
  } finally {
    closeSync(fd);
  }
  const lastNewline = buf.lastIndexOf(0x0a);
  if (lastNewline < 0) return { text: "", nextOffset: start };
  const complete = buf.subarray(0, lastNewline).toString("utf8");
  const lines = complete.split("\n").filter(Boolean);
  return {
    text: conversationTurns(lines).join("\n"),
    nextOffset: start + lastNewline + 1,
  };
}
