/**
 * One way to retry a call to another service (owner ask 2026-11-05: retry
 * what can be retried, handle 429s). Before this, each caller had its own
 * rule or none: Langfuse scores were dropped on the first failure, and the
 * review queues retried a rejected request forever.
 *
 * - Only what trying again can help is retried: a timeout, a dropped
 *   connection, HTTP 408, 425, 429 or 5xx. A 400, 401, 403 or 404 fails at once.
 * - The service's Retry-After is honoured, in seconds or as an HTTP date
 *   (RFC 9110). A wait longer than the caller allows is not waited out: the
 *   call fails, and the caller's own fallback takes over.
 * - Waits grow and are jittered (AWS "full jitter"), so many callers never
 *   retry in step.
 * - A signal (a turn's deadline) cuts every wait short.
 */
/** Statuses that say trying again can help: timeout, too early, too many, or a server fault. */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/** A non-2xx answer, with how long the service asked us to wait. */
export class HttpStatusError extends Error {
  /** From the service's Retry-After; null when it did not say. */
  public readonly retryAfterMs: number | null;

  public constructor(
    message: string,
    public readonly status: number,
    waitMs: number | null = null,
  ) {
    super(message);
    this.name = "HttpStatusError";
    this.retryAfterMs = waitMs;
  }
}

/** Retry-After in milliseconds; null when absent or unreadable. */
export function retryAfterMs(header: string | null | undefined, now = Date.now()): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1_000;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/** Throws an HttpStatusError for a non-2xx response; returns it unchanged otherwise. */
export function assertOk(response: Response, what: string): Response {
  if (response.ok) return response;
  throw new HttpStatusError(
    `${what} answered ${response.status}`,
    response.status,
    retryAfterMs(response.headers.get("retry-after")),
  );
}

/** Error codes of a connection that failed or dropped; trying again can help. */
const NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
]);

export function isRetryableError(error: unknown): boolean {
  if (error instanceof HttpStatusError) return isRetryableStatus(error.status);
  if (!(error instanceof Error)) return false;
  // AbortSignal.timeout() rejects with a TimeoutError: that one attempt was too slow.
  if (error.name === "TimeoutError") return true;
  const code = (error as { code?: unknown }).code;
  const causeCode = (error.cause as { code?: unknown } | undefined)?.code;
  if (typeof code === "string" && NETWORK_CODES.has(code)) return true;
  if (typeof causeCode === "string" && NETWORK_CODES.has(causeCode)) return true;
  // fetch() rejects with a bare TypeError ("fetch failed") when the connection fails.
  return error.name === "TypeError" && /fetch failed/i.test(error.message);
}

/** A sleep that ends early, rejecting with the signal's reason, when the signal fires. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface RetryOptions {
  /** Sends in all, the first included. Default 3. */
  attempts?: number;
  /** The first wait's ceiling; each later one doubles. Default 200 ms. */
  baseDelayMs?: number;
  /** No wait is longer than this. Default 5 s. */
  maxDelayMs?: number;
  /** A Retry-After longer than this is not waited out: the call fails. Default maxDelayMs. */
  maxRetryAfterMs?: number;
  /** Cuts waits short and stops retrying (a turn's deadline). */
  signal?: AbortSignal;
  /** Whether trying again can help; default isRetryableError. */
  retryable?: (error: unknown) => boolean;
  /** Told before each wait, for a log line. */
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
  random?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** The wait before send `attempt + 1`: Retry-After when given, else full jitter. */
export function retryDelayMs(
  error: unknown,
  attempt: number,
  options: Pick<RetryOptions, "baseDelayMs" | "maxDelayMs" | "random"> = {},
): number {
  const maxDelay = options.maxDelayMs ?? 5_000;
  if (error instanceof HttpStatusError && error.retryAfterMs !== null) {
    return Math.min(error.retryAfterMs, maxDelay);
  }
  const ceiling = Math.min(maxDelay, (options.baseDelayMs ?? 200) * 2 ** (attempt - 1));
  return Math.round((options.random ?? Math.random)() * ceiling);
}

/** Runs `call`, and runs it again while trying again can help. The last error is thrown. */
export async function withRetry<T>(
  call: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const retryable = options.retryable ?? isRetryableError;
  const maxRetryAfter = options.maxRetryAfterMs ?? options.maxDelayMs ?? 5_000;
  const wait = options.sleep ?? abortableSleep;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call(attempt);
    } catch (error) {
      if (attempt >= attempts || !retryable(error) || options.signal?.aborted) throw error;
      if (
        error instanceof HttpStatusError &&
        error.retryAfterMs !== null &&
        error.retryAfterMs > maxRetryAfter
      ) {
        throw error;
      }
      const delayMs = retryDelayMs(error, attempt, options);
      options.onRetry?.({ attempt, delayMs, error });
      await wait(delayMs, options.signal);
    }
  }
}
