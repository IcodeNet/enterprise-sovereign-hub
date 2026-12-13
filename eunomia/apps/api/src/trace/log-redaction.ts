/**
 * The API logger's redaction list. Fastify logs through pino, and pino's
 * `redact` option replaces the value at each path below with "[redacted]"
 * before a log line is written, so a credential that reaches a log call
 * (a request's headers, an error carrying a request, a body logged while
 * debugging) never reaches the log.
 *
 * Fastify's default request log line holds the method, URL and address, not
 * headers or bodies, so nothing leaks today; this list is the guard for the
 * day someone logs more. Pino matches paths exactly, with `*` standing for
 * one level, so header names are written in the lower case Node gives them
 * and body fields in each spelling the code base uses. The trace mask
 * (trace-mask.ts) is broader: it matches any field name ending in a
 * credential word, at any depth and ignoring case. Pino cannot do that, so
 * this list names the headers and fields the code base actually uses.
 */

import type { FastifyServerOptions } from "fastify";

export const REDACTED = "[redacted]";

/** Request and response headers that carry a credential. Node lower-cases incoming header names. */
const CREDENTIAL_HEADERS = [
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  // The platform's request signature (platform/outbound.ts, signBody).
  "eunomia-signature",
  // Signatures on inbound webhooks: a chat channel's (channel-signature) and Langfuse's.
  "channel-signature",
  "x-langfuse-signature",
] as const;

/** Body and object fields that carry a credential, in each spelling used. */
const CREDENTIAL_FIELDS = [
  "authorization",
  "token",
  "password",
  "secret",
  "apiKey",
  "api_key",
  "client_secret",
  "clientSecret",
  "refresh_token",
  "refreshToken",
  "access_token",
  "accessToken",
  "cookie",
  "signature",
] as const;

function headerPath(prefix: string, header: string): string {
  return /^[a-z_$][\w$]*$/i.test(header) ? `${prefix}.${header}` : `${prefix}["${header}"]`;
}

/** Every path pino redacts: headers wherever a request or response is logged, fields one or two levels deep. */
export const LOG_REDACT_PATHS: readonly string[] = [
  ...CREDENTIAL_HEADERS.flatMap((header) => [
    headerPath("req.headers", header),
    headerPath("res.headers", header),
    headerPath("headers", header),
    headerPath("*.headers", header),
  ]),
  ...CREDENTIAL_FIELDS.flatMap((field) => [field, `*.${field}`, `*.*.${field}`]),
];

type LoggerOption = boolean | { level?: string; stream?: NodeJS.WritableStream } | undefined;

/**
 * The Fastify `logger` option with the redaction list added. `false` stays
 * off; `true` or nothing becomes pino's defaults plus redaction; an object
 * keeps its level and stream.
 */
export function withLogRedaction(logger: LoggerOption): FastifyServerOptions["logger"] {
  if (logger === false) return false;
  const base = logger === true || logger === undefined ? {} : logger;
  return { ...base, redact: { paths: [...LOG_REDACT_PATHS], censor: REDACTED } };
}
