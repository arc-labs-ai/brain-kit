// @ts-check
/**
 * Hook event dispatch: one entry that runs the handler for an event and
 * always answers with stdout text or "", never an error; and the distill job
 * the detached worker runs.
 */

export { runDistillJob } from "./checkpoint.mjs";
export { runHook } from "./dispatch.mjs";
