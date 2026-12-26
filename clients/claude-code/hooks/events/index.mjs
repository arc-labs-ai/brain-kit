// @ts-check
/**
 * Hook event dispatch: one entry that runs the handler for an event and
 * always answers with stdout text or "", never an error; the distill job
 * the detached worker runs; and the guide SessionStart gives Claude.
 */

export { runHook } from "./dispatch.mjs";
export { runDistillJob } from "./checkpoint.mjs";
export { sessionGuide } from "./session-start.mjs";
