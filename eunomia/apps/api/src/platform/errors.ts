/**
 * The public API's one error shape (docs/public-api.md): `message` is for the
 * platform's developer; `customer_message`, when there is one, comes from the
 * error catalogue and is safe to show the customer.
 */
import type { FastifyReply } from "fastify";
import type { ErrorClass } from "../errors/catalogue.js";

export type PublicErrorCode =
  | "not_found"
  | "unauthenticated"
  | "permission_denied"
  | "invalid_argument"
  | "failed_precondition"
  | "resource_exhausted"
  | "already_exists"
  | "unavailable"
  | "deadline_exceeded"
  | "internal";

export const CODE_FOR_CLASS: Record<ErrorClass, PublicErrorCode> = {
  input_invalid: "invalid_argument",
  rate_limited: "resource_exhausted",
  stream_limited: "resource_exhausted",
  auth_unavailable: "unavailable",
  auth_invalid: "unauthenticated",
  maintenance: "unavailable",
  overloaded: "unavailable",
  audit_unavailable: "unavailable",
  tool_unavailable: "unavailable",
  tool_invalid_output: "internal",
  model_unavailable: "unavailable",
  model_quota_exhausted: "resource_exhausted",
  content_filtered: "failed_precondition",
  turn_deadline: "deadline_exceeded",
  internal: "internal",
};

export function publicError(
  code: PublicErrorCode,
  message: string,
  details: Record<string, unknown> = {},
) {
  return { code, message, details };
}

export function sendPublicError(
  reply: FastifyReply,
  status: number,
  code: PublicErrorCode,
  message: string,
  details: Record<string, unknown> = {},
) {
  return reply.status(status).send(publicError(code, message, details));
}

/** A catalogue failure (a turn that could not finish, maintenance) in the public shape. */
export function publicErrorFromCatalogue(body: {
  errorClass: ErrorClass;
  reply: string | null;
  retryable: boolean;
  traceId: string;
}) {
  return publicError(CODE_FOR_CLASS[body.errorClass], "The request could not be completed.", {
    trace_id: body.traceId,
    retryable: body.retryable,
    ...(body.reply ? { customer_message: body.reply } : {}),
  });
}
