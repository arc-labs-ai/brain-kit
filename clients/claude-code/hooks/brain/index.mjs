// @ts-check
/**
 * Brain as the hooks use it: recall, store and forget in the project space or
 * the personal space, as one user, through `@brain-db/sdk`'s HTTP client.
 */

/** @typedef {import("./client.mjs").BrainClient} BrainClient */
/** @typedef {import("./client.mjs").BrainSpaces} BrainSpaces */
/** @typedef {import("./client.mjs").RecallHit} RecallHit */
/** @typedef {import("./client.mjs").RecallResult} RecallResult */
/** @typedef {import("./client.mjs").SpaceChoice} SpaceChoice */
/** @typedef {import("./client.mjs").StoreResult} StoreResult */

export { createBrainClient } from "./client.mjs";
