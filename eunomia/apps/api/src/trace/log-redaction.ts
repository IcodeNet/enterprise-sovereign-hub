/**
 * The API logger's redaction. Fastify logs through pino; this file gives
 * that logger two guards, so a credential or a personal-data field that
 * reaches a log call (a request's headers, an error carrying a request, a
 * body logged while debugging) is written as "[redacted]", never as itself.
 *
 * 1. Field names. Every logged object is checked with the trace mask's own
 *    name rule (isMaskedKey in trace-mask.ts): a field whose name ends like a
 *    credential (`token`, `secret`, `apiKey`, `privateKey`, `passphrase`,
 *    `Authorization`, `channelSecret` ...) or names personal data (`email`,
 *    `phone` ...) is replaced whole, at any depth and ignoring case, dashes
 *    and underscores. The logger calls that function rather than keeping a
 *    list of its own, so the two can never drift apart. Fields the trace mask
 *    leaves readable (`totalTokens`, `idempotencyKey`, `keyId`, `publicKey`)
 *    stay readable here too. Field values are not scanned for patterns (the
 *    trace mask's second pass): logs keep ids and amounts readable.
 * 2. Header paths. pino's `redact` option still replaces the credential
 *    headers below wherever a request or response is logged. The name rule
 *    already catches these names; the paths stay as a second, independent
 *    guard on the place credentials most often travel.
 *
 * Logs are on the hot path, so the name check is one pass over the logged
 * object, stops at MAX_LOG_DEPTH levels, and copies an object or array only
 * when something inside it is replaced: a log line with nothing to hide is
 * passed on untouched. It walks plain objects, arrays and errors; other class
 * instances (a Fastify request, a Date, a Buffer) are left to their own
 * serializers. Errors logged under `err` go through pino's standard error
 * serializer first and are then checked, so an error that carries a request
 * config with an `authorization` header is written without it.
 */

import type { FastifyServerOptions } from "fastify";
import { stdSerializers, type SerializedError } from "pino";
import { isMaskedKey } from "./trace-mask.js";

export const REDACTED = "[redacted]";

/**
 * Nesting levels the name check walks. pino writes at most 5 levels below
 * each logged field (its `depthLimit`), so anything deeper is never written
 * anyway; a deeper object is still replaced, in case that limit is raised.
 */
const MAX_LOG_DEPTH = 8;
const TOO_DEEP = "[too deep]";

/** pino's key for an error, which its error serializer handles (Fastify keeps the default). */
const ERROR_KEY = "err";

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

function headerPath(prefix: string, header: string): string {
  return /^[a-z_$][\w$]*$/i.test(header) ? `${prefix}.${header}` : `${prefix}["${header}"]`;
}

/** Every path pino redacts: the credential headers wherever a request or response is logged. */
export const LOG_REDACT_PATHS: readonly string[] = CREDENTIAL_HEADERS.flatMap((header) => [
  headerPath("req.headers", header),
  headerPath("res.headers", header),
  headerPath("headers", header),
  headerPath("*.headers", header),
]);

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Returns the value with every field the trace mask would hide replaced by
 * "[redacted]". The same reference comes back when nothing is replaced.
 */
function redactValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    if (depth >= MAX_LOG_DEPTH) return TOO_DEEP;
    let copy: unknown[] | undefined;
    for (let i = 0; i < value.length; i++) {
      const inner = redactValue(value[i], depth + 1);
      if (inner !== value[i]) {
        copy ??= value.slice();
        copy[i] = inner;
      }
    }
    return copy ?? value;
  }
  // An error nested in a logged object is written as its own enumerable
  // fields (JSON), so a copy of those fields writes the same line.
  if (!isPlainObject(value) && !(value instanceof Error)) return value;
  if (depth >= MAX_LOG_DEPTH) return TOO_DEEP;
  const fields = value as Record<string, unknown>;
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(fields)) {
    const inner = fields[key];
    const next = isMaskedKey(key) ? REDACTED : redactValue(inner, depth + 1);
    if (next !== inner) {
      copy ??= { ...fields };
      copy[key] = next;
    }
  }
  return copy ?? value;
}

/**
 * pino's `formatters.log`: runs over each logged object before it is written.
 * The `err` field is skipped here and checked by redactError, after pino's
 * error serializer has turned it into fields (keeping its type and stack).
 */
export function redactLogObject(object: Record<string, unknown>): Record<string, unknown> {
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(object)) {
    if (key === ERROR_KEY) continue;
    const inner = object[key];
    const next = isMaskedKey(key) ? REDACTED : redactValue(inner, 1);
    if (next !== inner) {
      copy ??= { ...object };
      copy[key] = next;
    }
  }
  return copy ?? object;
}

/** The `err` serializer: pino's standard one, then the name check on what it produced. */
export function redactError(error: Error): SerializedError {
  const serialized = stdSerializers.err(error);
  // Not an error (a plain object logged as `err`): pino passes it through as it is.
  if (serialized === null || typeof serialized !== "object") return serialized;
  if ((serialized as unknown) === error) return redactValue(error, 1) as SerializedError;
  // pino's serializer returns a fresh object of its own, so it is safe to change in place.
  const fields = serialized as unknown as Record<string, unknown>;
  for (const key of Object.keys(fields)) {
    fields[key] = isMaskedKey(key) ? REDACTED : redactValue(fields[key], 1);
  }
  return serialized;
}

type LoggerOption = boolean | { level?: string; stream?: NodeJS.WritableStream } | undefined;

/**
 * The Fastify `logger` option with redaction added. `false` stays off; `true`
 * or nothing becomes pino's defaults plus redaction; an object keeps its
 * level and stream.
 */
export function withLogRedaction(logger: LoggerOption): FastifyServerOptions["logger"] {
  if (logger === false) return false;
  const base = logger === true || logger === undefined ? {} : logger;
  return {
    ...base,
    redact: { paths: [...LOG_REDACT_PATHS], censor: REDACTED },
    formatters: { log: redactLogObject },
    serializers: { err: redactError },
  };
}
