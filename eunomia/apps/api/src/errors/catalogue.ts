/**
 * The one list of ways a turn can fail (design review, section 2). Each class
 * decides, in one place, the HTTP status, what the customer is told, whether
 * trying again can help, and which audit outcome is written. The rule behind
 * it: control-plane failures (auth, policy, consent, audit) fail closed and
 * refuse; data- and model-plane failures degrade or say exactly what is
 * unavailable; the wording is chosen by what the customer can do next.
 *
 * Customer wording is a draft for the owner to check against the tone-of-
 * voice principles. Internal error messages never reach the customer.
 */
import { assistantProfileFromEnv } from "../agent/assistant-profile.js";
import type { PolicyAuditOutcome } from "../policy-audit/contracts.js";

export const ERROR_CLASSES = [
  "input_invalid",
  "rate_limited",
  "stream_limited",
  "auth_unavailable",
  "auth_invalid",
  "maintenance",
  "overloaded",
  "audit_unavailable",
  "tool_unavailable",
  "tool_invalid_output",
  "model_unavailable",
  "model_quota_exhausted",
  "content_filtered",
  "turn_deadline",
  "internal",
] as const;

export type ErrorClass = (typeof ERROR_CLASSES)[number];

export interface ErrorClassSpec {
  httpStatus: number;
  /** Whether the customer trying again can help; "after_wait" pairs with Retry-After. */
  retry: "no" | "now" | "after_wait" | "not_applicable";
  /**
   * Shown to the customer; null where the offline reply is served instead.
   * {assistantName} and {askAbout} are this installation's own words.
   */
  customerMessage: string | null;
  /** Audit outcome written for a turn that ends this way; null before a turn exists. */
  auditOutcome: PolicyAuditOutcome | null;
  /** Wakes an operator: something a person must fix, not a passing blip. */
  alert: boolean;
}

export const ERROR_CATALOGUE = {
  input_invalid: {
    httpStatus: 400,
    retry: "no",
    customerMessage: "I couldn't read that message. Please try again.",
    auditOutcome: null,
    alert: false,
  },
  rate_limited: {
    httpStatus: 429,
    retry: "after_wait",
    customerMessage: "You're sending messages quickly. Please wait a moment.",
    auditOutcome: null,
    alert: false,
  },
  /**
   * The developer view's live-event stream is over one of its caps (open
   * streams per customer, or in all; realtime/live-stream.ts). 429, not 503:
   * the server is healthy and the caller only needs to come back after
   * Retry-After. Its own entry because `rate_limited` speaks of sending
   * messages, which a stream does not do.
   */
  stream_limited: {
    httpStatus: 429,
    retry: "after_wait",
    customerMessage:
      "Too many live-event streams are open. The developer view reconnects by itself in a few seconds.",
    auditOutcome: null,
    alert: false,
  },
  auth_unavailable: {
    httpStatus: 503,
    retry: "now",
    customerMessage: "We can't confirm it's you right now. Please try again shortly.",
    auditOutcome: null,
    alert: true,
  },
  auth_invalid: {
    httpStatus: 401,
    retry: "no",
    customerMessage: "Please sign in again to continue.",
    auditOutcome: null,
    alert: false,
  },
  maintenance: {
    httpStatus: 503,
    retry: "after_wait",
    customerMessage:
      "{assistantName} is down for planned maintenance. Please come back a little later.",
    auditOutcome: null,
    alert: false,
  },
  /**
   * Too many turns already running in this process (the in-flight limit,
   * shared/turn-slots.ts): refused at once so the turns already accepted
   * keep a bounded wait. A passing blip, not a fault: no alert.
   */
  overloaded: {
    httpStatus: 503,
    retry: "after_wait",
    customerMessage: "We're busier than usual. Please try again in a moment.",
    auditOutcome: null,
    alert: false,
  },
  audit_unavailable: {
    httpStatus: 503,
    retry: "now",
    customerMessage: "Something went wrong on our side. Nothing has changed. Please try again.",
    auditOutcome: null,
    alert: true,
  },
  tool_unavailable: {
    httpStatus: 200,
    retry: "now",
    customerMessage:
      "I can't reach your account details right now. Nothing has changed. Please try again in a few minutes.",
    auditOutcome: "turn_failed",
    alert: false,
  },
  tool_invalid_output: {
    httpStatus: 200,
    retry: "no",
    customerMessage:
      "I can't reach your account details right now. Nothing has changed. Please try again in a few minutes.",
    auditOutcome: "turn_failed",
    alert: true,
  },
  model_unavailable: {
    httpStatus: 200,
    retry: "not_applicable",
    customerMessage: null,
    auditOutcome: "reply_served",
    alert: false,
  },
  model_quota_exhausted: {
    httpStatus: 200,
    retry: "not_applicable",
    customerMessage: null,
    auditOutcome: "reply_served",
    alert: true,
  },
  content_filtered: {
    httpStatus: 200,
    retry: "no",
    customerMessage: "I can't help with that here. You can ask me about {askAbout}.",
    auditOutcome: "reply_served",
    alert: false,
  },
  turn_deadline: {
    httpStatus: 503,
    retry: "now",
    customerMessage: "That took too long. Please try again.",
    auditOutcome: "turn_failed",
    alert: false,
  },
  internal: {
    httpStatus: 500,
    retry: "now",
    customerMessage: "Something went wrong on our side. Nothing has changed.",
    auditOutcome: "turn_failed",
    alert: true,
  },
} as const satisfies Record<ErrorClass, ErrorClassSpec>;

/** An error that already knows its class; anything else is treated as `internal`. */
export class TurnError extends Error {
  public constructor(
    public readonly errorClass: ErrorClass,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "TurnError";
  }
}

export function errorClassOf(error: unknown): ErrorClass {
  return error instanceof TurnError ? error.errorClass : "internal";
}

function installationWording(message: string | null): string | null {
  if (message === null) return null;
  const { name, askAbout } = assistantProfileFromEnv();
  return message.replace("{assistantName}", name).replace("{askAbout}", askAbout);
}

/**
 * The body a customer-facing failure returns. Built only from the catalogue,
 * so an internal message (a stack, a path, a credential) can never leak.
 */
export function errorReplyBody(error: unknown, traceId: string) {
  const errorClass = errorClassOf(error);
  const spec: ErrorClassSpec = ERROR_CATALOGUE[errorClass];
  return {
    errorClass,
    reply: installationWording(spec.customerMessage),
    retryable: spec.retry === "now" || spec.retry === "after_wait",
    traceId,
  };
}
