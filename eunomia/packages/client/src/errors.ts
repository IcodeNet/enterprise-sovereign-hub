import type { ApiErrorBody } from "./generated/api.js";

/** Why a call failed, in one type. `status` is 0 when no answer came back at all. */
export class EunomiaApiError extends Error {
  override readonly name = "EunomiaApiError";
  /** The HTTP status (401, 409, 503 ...), or 0 when the server could not be reached. */
  readonly status: number;
  /** The API's error code (see docs/public-api.md, Errors), or "network_error" / "unreadable_error" for the two cases the API did not answer in its own shape. */
  readonly code: string;
  /** The API's error body as sent, or undefined when the answer was not in the API's shape. */
  readonly body: ApiErrorBody | undefined;
  /** The id to quote when asking for help: the body's `details.trace_id`, else the `x-request-id` / `x-trace-id` header. */
  readonly requestId: string | undefined;
  /** True when the API says the same call may succeed if tried again (`details.retryable`). */
  readonly retryable: boolean;
  /** The client method that failed, e.g. "sendMessage". */
  readonly operation: string;
  /**
   * How many seconds the API asked you to wait before trying again, from its
   * `Retry-After` header: sent with 409 "That message is being answered.",
   * 429 "too many requests" (resource_exhausted) and 503 "unavailable".
   * Undefined when the header was missing or could not be read.
   */
  readonly retryAfterSeconds: number | undefined;

  constructor(input: {
    operation: string;
    status: number;
    code: string;
    message: string;
    body?: ApiErrorBody;
    requestId?: string;
    retryAfterSeconds?: number;
    cause?: unknown;
  }) {
    super(
      `Eunomia API ${input.operation} failed: ${input.status === 0 ? "no response" : input.status} (${input.code}) ${input.message}`,
      input.cause === undefined ? undefined : { cause: input.cause },
    );
    this.status = input.status;
    this.code = input.code;
    this.body = input.body;
    this.requestId = input.requestId;
    this.retryable = input.body?.details["retryable"] === true;
    this.operation = input.operation;
    this.retryAfterSeconds = input.retryAfterSeconds;
  }
}

/**
 * A `Retry-After` header value in whole seconds, or undefined when it cannot
 * be read. RFC 9110 (the HTTP standard), section 10.2.3, allows two forms: a
 * number of seconds ("5") or a date ("Wed, 16 Dec 2026 12:00:05 GMT"). A date
 * becomes the seconds from `now` until then, rounded up, and 0 if it has
 * passed. Anything else (a negative or fractional number, words, a number too
 * big to be exact) is ignored rather than guessed.
 */
export function parseRetryAfter(
  value: string | null,
  now: number = Date.now(),
): number | undefined {
  if (value === null) return undefined;
  const text = value.trim();
  if (/^\d+$/.test(text)) {
    const seconds = Number(text);
    return Number.isSafeInteger(seconds) ? seconds : undefined;
  }
  // A date must name a day; this keeps a bare number such as "-1" or "1.5" out.
  if (!/^[A-Za-z]{3}, /.test(text)) return undefined;
  const at = Date.parse(text);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate["code"] === "string" && typeof candidate["message"] === "string";
}
