// @ts-check
/**
 * Which space a fact belongs to: the user's personal space, for how the user
 * likes to work across every project (preferences, style, tooling habits,
 * communication), or the project space, for what is specific to this work
 * (decisions, fixes, architecture, gotchas, conventions of the codebase).
 *
 * A fact is personal only when it is about the user and names nothing of a
 * project; anything unclear is a project fact.
 */

/** @typedef {"project" | "personal"} SpaceKind */

/** The fact is about the user's own preferences, habits or style. */
const PERSONAL = [
  /\b(?:i|i'm|i've|i'd|me|my|user|user's|the user|the user's)\b[^.;]{0,40}?\b(?:prefer|prefers|preferred|preference|preferences|like|likes|liked|love|loves|dislike|dislikes|hate|hates|want|wants|wanted|habit|habits|style|always|never|usually|tend|tends)\b/i,
  /\b(?:my|user's|the user's)\s+(?:editor|shell|terminal|keyboard|os|operating system|setup|dotfiles|workflow|timezone|time zone|name|pronouns|role|tone|writing style|coding style)\b/i,
  /^\s*(?:always|never)\s+(?:answer|reply|respond|explain|write|address|call|greet|summari[sz]e)\b/i,
  /\b(?:answers?|replies|responses|explanations)\b[^.;]{0,30}\b(?:concise|terse|short|brief|detailed|verbose|in (?:english|french|german|spanish|bullet points))\b/i,
];

/** The fact names something of a project, so it stays in the project space. */
const PROJECT = [
  /\b(?:this|the|our)\s+(?:repo|repository|project|codebase|service|services|app|application|module|package|crate|monorepo|gateway|database|schema|api|endpoint|pipeline|branch|build|ci|deploy|deployment|cluster|book|chapter|paper|draft|report|manuscript|thesis|document|docs)\b/i,
  /\b(?:in|for|of)\s+(?:the\s+)?[\w./-]+\s+(?:repo|repository|service|crate|package|module|project)\b/i,
  /\b[\w./-]+\.(?:rs|ts|tsx|js|mjs|cjs|py|go|java|kt|rb|md|mdx|json|ya?ml|toml|sql|sh|tex|docx)\b/i,
  /\bport\s+\d+/i,
  /\b(?:we|we've|we're|our|team)\b/i,
];

/**
 * A standing rule for how work is done: an obligation or prohibition, or a
 * named tool, command or convention. A claim about what the code does or what
 * happened to it is not one.
 */
const CONVENTION = [
  /\b(?:always|never|must|mustn't|should|shouldn't|do not|don't)\b/i,
  /\b(?:conventions?|rules?|style guide|linter|lint|formatter|package manager|commands?)\b/i,
  /\b(?:pnpm|npm|npx|yarn|bun|deno|cargo|rustfmt|clippy|pip|uv|poetry|pytest|vitest|jest|eslint|biome|prettier|gradle|maven)\b/i,
];

/**
 * Whether a memory states a convention of the work: tooling, commands or a
 * project rule, which every task in the project must follow whatever its topic.
 * @param {string} text
 */
export function isConvention(text) {
  return CONVENTION.some((re) => re.test(text));
}

/**
 * @param {string} fact
 * @returns {SpaceKind}
 */
export function classifyFact(fact) {
  if (PROJECT.some((re) => re.test(fact))) return "project";
  return PERSONAL.some((re) => re.test(fact)) ? "personal" : "project";
}

/**
 * A space tag a distiller bullet opens with, "[personal]" or "[project]",
 * and the fact after it. Without a tag the fact is classified by its text.
 * @param {string} bullet
 * @returns {{ text: string, space: SpaceKind }}
 */
export function splitSpaceTag(bullet) {
  const m = /^\s*[[(](personal|project)[\])]\s*:?\s*(.*)$/i.exec(bullet);
  if (!m || m[1] === undefined || m[2] === undefined) {
    return { text: bullet, space: classifyFact(bullet) };
  }
  return {
    text: m[2],
    space: /** @type {SpaceKind} */ (m[1].toLowerCase()),
  };
}
