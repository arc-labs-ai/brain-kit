// @ts-check
/**
 * The Brain HTTP API as the hooks use it: recall, store and forget in the
 * project space or the personal space, as one user.
 */

/** @typedef {import("./client.mjs").BrainClient} BrainClient */
/** @typedef {import("./client.mjs").BrainSpaces} BrainSpaces */
/** @typedef {import("./client.mjs").RecallHit} RecallHit */
/** @typedef {import("./client.mjs").SpaceChoice} SpaceChoice */
/** @typedef {import("./client.mjs").StoreResult} StoreResult */

export { BrainError, createBrainClient } from "./client.mjs";
