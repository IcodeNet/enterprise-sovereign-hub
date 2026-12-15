export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Exponential backoff with jitter, capped at 10 seconds. `attempt` starts at 1. */
export function nextRetryDelayMs(attempt: number): number {
  const cappedAttempt = Math.min(Math.max(attempt, 1), 6);
  const baseDelayMs = 250 * Math.pow(2, cappedAttempt - 1);
  const jitterFactor = 0.75 + Math.random() * 0.5;
  return Math.min(10_000, Math.round(baseDelayMs * jitterFactor));
}

/**
 * The longest a server's Retry-After is waited out: one minute. The API asks
 * for a few seconds; a longer value is a mistake or a misbehaving proxy, and
 * the developer view should not sit idle for hours because of it.
 */
export const MAX_RETRY_AFTER_WAIT_MS = 60_000;

/**
 * The wait before reconnecting the live-event stream after a failed attempt:
 * the usual backoff, but never shorter than the server's Retry-After (whole
 * seconds; the API sends it with a 429 when its stream caps are reached), and
 * never longer than MAX_RETRY_AFTER_WAIT_MS because of it.
 */
export function streamRetryDelayMs(attempt: number, retryAfter: string | null): number {
  const backoff = nextRetryDelayMs(attempt);
  const seconds = retryAfter === null || retryAfter.trim() === "" ? NaN : Number(retryAfter);
  if (!Number.isFinite(seconds) || seconds <= 0) return backoff;
  return Math.max(backoff, Math.min(seconds * 1_000, MAX_RETRY_AFTER_WAIT_MS));
}
