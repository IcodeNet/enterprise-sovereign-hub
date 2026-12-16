/**
 * The public API's one error shape (docs/public-api.md): `message` is for the
 * platform's developer; `customer_message`, when there is one, comes from the
 * error catalogue and is safe to show the customer.
 */
import { randomUUID } from "node:crypto";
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

/**
 * Sends an error reply in the public shape. Every reply carries a trace id
 * (details.trace_id) to quote to support. A reply about a turn passes the
 * turn's own; any other gets a fresh random id, made for this one request and
 * written only to this server's log with the status and reason. It names no
 * key, partner, customer or conversation, so it tells a caller, even one
 * without a valid key, nothing it did not already know (issue #185).
 */
export function sendPublicError(
  reply: FastifyReply,
  status: number,
  code: PublicErrorCode,
  message: string,
  details: Record<string, unknown> = {},
) {
  let traceId = details["trace_id"];
  if (typeof traceId !== "string") {
    traceId = randomUUID();
    reply.request.log.info({ traceId, status, code, reason: message }, "public API error reply");
  }
  return reply.status(status).send(publicError(code, message, { trace_id: traceId, ...details }));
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
