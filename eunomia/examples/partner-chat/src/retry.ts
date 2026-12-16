/**
 * Waiting and trying again when the Eunomia API says "try again later".
 *
 * Only a 409, 429 or 503 that the API itself marks retryable is tried again,
 * and always with the same ids, so the API returns what it stored instead of
 * answering a message twice (docs/public-api.md, "Retries").
 */
import { EunomiaApiError } from "@eunomia/client";

/** The statuses that can mean "try again later". Only those the API also marks `retryable` are retried. */
export const TRY_AGAIN_STATUSES = new Set([409, 429, 503]);
/** How many times a call is made in all, the first one included. */
export const MAX_TRIES = 4;
/** The wait when a retryable answer has no usable `Retry-After` header. */
export const DEFAULT_WAIT_SECONDS = 1;
/** The longest wait, whatever `Retry-After` asks for, so `Retry-After: 3600` cannot hold a request for an hour. */
export const MAX_WAIT_SECONDS = 30;

/**
 * Seconds to wait, from the SDK's `error.retryAfterSeconds` (the `Retry-After`
 * header, or undefined when the server sent none or it could not be read):
 * the default when it is missing, and never more than MAX_WAIT_SECONDS.
 */
export function waitSeconds(retryAfterSeconds: number | undefined): number {
  if (retryAfterSeconds === undefined) return DEFAULT_WAIT_SECONDS;
  return Math.min(retryAfterSeconds, MAX_WAIT_SECONDS);
}

export interface RetryOptions {
  /** Waits the given seconds. Tests pass their own, so they do not really wait. */
  sleep?: (seconds: number) => Promise<void>;
  /** Where to say that a call is being tried again. */
  log?: (line: string) => void;
}

const realSleep = (seconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));

/** Runs `call`; on a retryable 409, 429 or 503 waits as asked and runs it again, up to MAX_TRIES times. */
export async function withRetry<T>(call: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const sleep = options.sleep ?? realSleep;
  const log = options.log ?? console.log;
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const tryAgain =
        error instanceof EunomiaApiError &&
        error.retryable &&
        TRY_AGAIN_STATUSES.has(error.status) &&
        attempt < MAX_TRIES;
      if (!tryAgain) throw error;
      const seconds = waitSeconds(error.retryAfterSeconds);
      log(
        `try again later: ${error.status} ${error.code}; waiting ${seconds} s (Retry-After), then sending the same call again`,
      );
      await sleep(seconds);
    }
  }
}
