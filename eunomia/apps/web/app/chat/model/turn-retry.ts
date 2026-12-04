/**
 * When a failed chat turn is sent again by itself (owner ask 2026-11-05:
 * "error handling with retry for things that can be retried, and handling
 * 429s"). Safe because every send of one turn carries the same
 * Idempotency-Key: the API runs the turn once and replays its reply, so a
 * retry never stores the turn twice or uses the daily allowance twice.
 *
 * Retried by itself, at most twice: the request never reached the API, the
 * API was unreachable (502 from the proxy), or the API said trying again can
 * help. A 429 waits as long as Retry-After asks, when that is short; a
 * longer wait is told to the customer, with the time, and a Try again button.
 * Maintenance has its own banner and is never retried here.
 */
export const MAX_AUTO_RETRIES = 2;
/** The longest Retry-After waited out without asking the customer. */
export const MAX_AUTO_WAIT_MS = 5_000;
const BASE_DELAY_MS = 600;

export type FailedTurn = {
  /** The HTTP status; 0 when the request never reached the API. */
  status: number;
  body: { errorClass?: string; retryable?: boolean; upstreamUnavailable?: boolean };
  retryAfter: string | null;
};

export type RetryDecision =
  | { retry: true; delayMs: number }
  /** waitMs: how long the API asked the customer to wait (a 429), when it said. */
  | { retry: false; retryable: boolean; waitMs?: number };

/** Retry-After in milliseconds: seconds or an HTTP date (RFC 9110); null when absent or unreadable. */
export function retryAfterMs(header: string | null, now: number = Date.now()): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1_000;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/** Exponential from 600 ms, with jitter so many tabs never retry in step. `attempt` starts at 1. */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  return Math.round(BASE_DELAY_MS * 2 ** (attempt - 1) * (0.75 + random() * 0.5));
}

/** Whether trying again can help at all, by itself or by the customer's hand. */
export function canRetry(failed: FailedTurn): boolean {
  if (failed.body.errorClass === "maintenance") return false;
  if (failed.status === 0) return true;
  if (failed.status === 502 && failed.body.upstreamUnavailable === true) return true;
  return failed.body.retryable === true || failed.status === 429;
}

/** What to do after `attempt` sends of this turn have failed (attempt starts at 1). */
export function retryDecision(
  failed: FailedTurn,
  attempt: number,
  now: number = Date.now(),
  random: () => number = Math.random,
): RetryDecision {
  if (!canRetry(failed)) return { retry: false, retryable: false };
  const asked = retryAfterMs(failed.retryAfter, now);
  if (failed.status === 429) {
    const waitMs = asked ?? 1_000;
    if (waitMs > MAX_AUTO_WAIT_MS || attempt > MAX_AUTO_RETRIES)
      return { retry: false, retryable: true, waitMs };
    return { retry: true, delayMs: waitMs };
  }
  if (attempt > MAX_AUTO_RETRIES) return { retry: false, retryable: true };
  // A Retry-After on any other reply is honoured too, when short.
  if (asked !== null && asked <= MAX_AUTO_WAIT_MS) return { retry: true, delayMs: asked };
  return { retry: true, delayMs: backoffMs(attempt, random) };
}

/** "Please wait 40 seconds, then try again." for a 429 too long to wait out by itself. */
export function waitSentence(waitMs: number): string {
  const seconds = Math.max(1, Math.ceil(waitMs / 1_000));
  if (seconds < 90) return `Please wait ${seconds} seconds, then try again.`;
  return `Please wait ${Math.ceil(seconds / 60)} minutes, then try again.`;
}
