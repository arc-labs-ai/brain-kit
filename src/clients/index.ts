/**
 * The client layer: which agent clients exist, how each is configured, and how
 * the shared pieces (JSON merging, subprocesses, portable skills) work.
 *
 * Exports only. Everything here is implemented in a sibling file, and callers
 * import from this barrel rather than reaching past it — so moving a function
 * between `install.ts` and `targets.ts` is not a change to anyone else's
 * imports.
 */

export {
  agentSkillsDir,
  allSkillDirs,
  appSupport,
  type ClientTarget,
  copilotSkillsDir,
  knownIds,
  type Refusal,
  type RemoteSpec,
  resolveClients,
  type ServerSpec,
  skillArchivesDir,
  skillDirs,
  type SkillSurface,
  type StdioSpec,
  targetById,
  targets,
  type Transport,
  type Writer,
} from "./targets.js";

export {
  activePluginFolder,
  detect,
  install,
  installForConnect,
  inspect,
  KEY_PREFIX,
  MARKETPLACE,
  MARKETPLACE_SOURCE,
  type PluginSource,
  pluginSource,
  type MarketplaceState,
  marketplaceState,
  type Outcome,
  ownsEntry,
  PLUGIN,
  pluginsFrom,
  type Removal,
  removeMarketplace,
  SERVER_NAME,
  SERVER_PACKAGE,
  storedConfigRemains,
  uninstall,
} from "./install.js";

export { codexKey, installedKey, type KeyLocation } from "./keys.js";

export {
  backupPath,
  bearerOf,
  type ConfigFile,
  endpointOf,
  isRemote,
  type LocalEntry,
  mergeServer,
  readServer,
  type RemoteEntry,
  removeServer,
  type ServerEntry,
  WriteError,
  type WriteResult,
} from "./json.js";

export {
  available,
  jsonFrom,
  looksUnsupported,
  reasonFrom,
  run,
  type RunResult,
} from "./run.js";

export {
  allInstructionFiles,
  type InstructionResult,
  installInstructions,
  instructionsFile,
  removeInstructions,
} from "./instructions.js";

export {
  bundledSkillsDir,
  installSkills,
  installedSkills,
  packageSkills,
  removeSkillArchives,
  removeSkills,
  type SkillResult,
  skillName,
} from "./skills.js";
