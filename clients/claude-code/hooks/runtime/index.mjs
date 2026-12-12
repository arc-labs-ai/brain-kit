// @ts-check
/**
 * The hook process's local resources: configuration, the log, locked and
 * atomic JSON files, per-session state with its distill lock, per-session
 * Brain health, the project registry, the spaces and subject a session
 * addresses, and the transcript reader.
 */

/** @typedef {import("./config.mjs").HookConfig} HookConfig */
/** @typedef {import("./log.mjs").Logger} Logger */
/** @typedef {import("./health.mjs").Outage} Outage */
/** @typedef {import("./health.mjs").SessionHealth} SessionHealth */
/** @typedef {import("./project.mjs").ProjectScope} ProjectScope */
/** @typedef {import("./project.mjs").KeySpaces} KeySpaces */

export { loadConfig } from "./config.mjs";
export { sessionHealth } from "./health.mjs";
export { createLogger, silentLogger } from "./log.mjs";
export {
  PIN_FILE,
  claimProjectSpace,
  keySpaces,
  normalizeRemote,
  personalSpace,
  readPin,
  resolveProject,
  resolveSubject,
  toSlug,
} from "./project.mjs";
export { readJsonFile, updateJsonFile, writeJsonAtomic } from "./json-file.mjs";
export { takePinOffer } from "./registry.mjs";
export {
  acquireLock,
  loadState,
  normalizeFact,
  pruneStates,
  saveState,
} from "./state.mjs";
export { readTranscriptDelta } from "./transcript.mjs";
