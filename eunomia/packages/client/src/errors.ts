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

  constructor(input: {
    operation: string;
    status: number;
    code: string;
    message: string;
    body?: ApiErrorBody;
    requestId?: string;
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
  }
}

export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate["code"] === "string" && typeof candidate["message"] === "string";
}
