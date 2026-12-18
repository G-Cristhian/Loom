// Manual turns use 10 minutes; scheduled and workflow runs use 15 minutes.
export const RUN_TIMEOUT_MS = 15 * 60_000;
export const LONGEST_TURN_TIMEOUT_MS = RUN_TIMEOUT_MS;
// Allow time for a timed-out runner to finish saving its final reply.
export const RUN_TIMEOUT_GRACE_MS = 60_000;
