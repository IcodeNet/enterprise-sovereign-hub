import type { StuckExecutingCount } from "./store.js";

/**
 * A request still "executing" this long after its claim is treated as stuck:
 * a normal run takes moments. The same 10 minutes as the runbook's query
 * (docs/runbooks/approval-stuck-executing.md).
 */
export const STUCK_EXECUTING_AFTER_MS = 10 * 60 * 1000;

/** How often each server checks for stuck requests, after its first check at start. */
export const STUCK_EXECUTING_CHECK_EVERY_MS = 5 * 60 * 1000;

export interface StuckExecutingLog {
  warn(obj: object, msg: string): void;
}

/**
 * Counts requests still "executing" more than `STUCK_EXECUTING_AFTER_MS`
 * after their claim and logs one warning when there are any. It only reads:
 * nothing is reset or run again, because the action may already have run
 * (only a person can tell; see the runbook). A count that cannot be read is
 * logged too, and never stops the server. Returns the count, or null when it
 * could not be read.
 */
export async function warnAboutStuckExecuting(
  approvals: StuckExecutingCount,
  log: StuckExecutingLog,
  now: () => number = Date.now,
): Promise<number | null> {
  const before = new Date(now() - STUCK_EXECUTING_AFTER_MS).toISOString();
  try {
    const stuck = await approvals.countExecutingBefore(before);
    if (stuck > 0) {
      log.warn(
        { stuckExecuting: stuck, claimedBefore: before },
        "approvals stuck in executing: an approved action was claimed over 10 minutes ago and its result was never recorded; see docs/runbooks/approval-stuck-executing.md",
      );
    }
    return stuck;
  } catch (error) {
    log.warn({ err: error }, "approvals stuck in executing: the count could not be read");
    return null;
  }
}
