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
