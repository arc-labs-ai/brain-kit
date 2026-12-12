// @ts-check
/**
 * Remember-intent detection: the facts a user explicitly asks to keep.
 *
 * A sentence counts when it opens with an instruction to keep something —
 * "remember …", "note that …", "keep in mind …", "from now on …",
 * "going forward …", "we decided …", "correction: …". Questions ("do you
 * remember …?") and negations ("don't remember …") do not count.
 *
 * A fact replaces an earlier memory when its sentence says so: "instead of",
 * "no longer", "not … anymore", "switched/moved/migrated from or to",
 * "changed to", "replaces", or an explicit "correction:". Each fact is sent
 * to one space, the user's personal space or the project's.
 *
 * A follow-up is a prompt made only of acknowledgement words — "yes", "ok",
 * "go ahead", "sounds good", "keep going" — which carries no topic to recall.
 */

import { classifyFact } from "./classify.mjs";

const MAX_FACTS = 3;
const MIN_FACT_CHARS = 8;
const MAX_FACT_CHARS = 500;

/** Words a sentence may open with before the instruction itself. */
const LEAD = String.raw`^(?:(?:ok(?:ay)?|hey(?: claude)?|claude|also|and|btw|fyi|so|please|pls|just|one more thing)[,:!]?\s+)*`;

/** Wording that says a fact replaces something believed before. */
const REPLACES =
  /\b(?:instead of|rather than|no longer|not(?:\s+\S+){1,3}\s+anymore|replaces?|replaced|supersedes?|superseded|switched (?:from|to|over)|moved (?:from|to|over|off)|migrated (?:from|to|off)|changed (?:from|to)|is now|are now|now (?:uses?|lives?|runs?|listens?)|not\s+\S+\s+but)\b/i;

/**
 * Whether `text` says it replaces something believed before.
 * @param {string} text
 */
export function saysReplaces(text) {
  return REPLACES.test(text);
}

/**
 * Each rule maps one sentence shape to the fact it stores: `keep` stores the
 * whole sentence, otherwise the captured clause is stored.
 * @type {Array<{ re: RegExp, keep?: boolean, replaces?: boolean }>}
 */
const RULES = [
  {
    re: new RegExp(
      `${LEAD}(?:correction|to correct (?:that|this|an earlier note))\\s*[:,-]\\s*(.+)$`,
      "is",
    ),
    replaces: true,
  },
  { re: new RegExp(`${LEAD}remember(?:\\s+that)?\\s*[:,-]?\\s+(.+)$`, "is") },
  {
    re: new RegExp(
      `${LEAD}(?:note|make a note|take note|keep in mind|bear in mind)(?:\\s+that)?\\s*[:,-]?\\s+(.+)$`,
      "is",
    ),
  },
  {
    re: new RegExp(`${LEAD}(?:from now on|going forward|henceforth)\\b.+$`, "is"),
    keep: true,
  },
  {
    re: new RegExp(
      `${LEAD}(?:we(?:'ve| have)?|i(?:'ve| have)?|the team(?: has)?)\\s+(?:just\\s+)?decided\\b.+$`,
      "is",
    ),
    keep: true,
  },
];

/**
 * Split a prompt into sentences: line breaks, and sentence-ending punctuation
 * followed by whitespace.
 * @param {string} text
 * @returns {string[]}
 */
function sentences(text) {
  return text
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z"'(])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** @param {string} s */
function tidy(s) {
  const t = s.replace(/\s+/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * @typedef {object} RememberedFact
 * @property {string} text
 * @property {boolean} replaces  the sentence says it replaces an earlier fact
 * @property {import("./classify.mjs").SpaceKind} space
 */

/**
 * The facts a prompt asks to remember, at most three, in prompt order.
 * @param {string} prompt
 * @returns {RememberedFact[]}
 */
export function rememberIntent(prompt) {
  /** @type {RememberedFact[]} */
  const facts = [];
  for (const sentence of sentences(prompt)) {
    if (facts.length >= MAX_FACTS) break;
    if (sentence.endsWith("?")) continue;
    for (const rule of RULES) {
      const m = rule.re.exec(sentence);
      if (!m) continue;
      const clause = m[1] ?? "";
      // "remember to X" is a standing instruction, kept as one.
      const body = rule.keep
        ? sentence.replace(new RegExp(LEAD, "i"), "")
        : /^to\s/i.test(clause)
          ? `Remember ${clause}`
          : clause;
      const text = tidy(body).slice(0, MAX_FACT_CHARS);
      if (text.length >= MIN_FACT_CHARS) {
        facts.push({
          text,
          replaces: rule.replaces === true || REPLACES.test(sentence),
          space: classifyFact(text),
        });
      }
      break;
    }
  }
  return facts;
}

/** Words that acknowledge or steer the previous turn without naming a topic. */
const FOLLOW_UP_WORDS = new Set(
  (
    "yes yeah yea yep yup y ya no nope nah n ok okay k kk alright sure fine good great nice cool " +
    "perfect excellent awesome thanks thank you thx ty please pls go ahead on do it that this " +
    "continue proceed carry keep going next done agreed agree right correct exactly lgtm sgtm " +
    "sounds looks ship retry again try both all approved approve and then now same"
  ).split(" "),
);
const MAX_FOLLOW_UP_WORDS = 6;

/**
 * Whether `prompt` is only a short follow-up such as "yes", "ok" or "go
 * ahead": at most six words, every one an acknowledgement.
 * @param {string} prompt
 */
export function isFollowUp(prompt) {
  const words = prompt
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  return (
    words.length <= MAX_FOLLOW_UP_WORDS && words.every((w) => FOLLOW_UP_WORDS.has(w))
  );
}
