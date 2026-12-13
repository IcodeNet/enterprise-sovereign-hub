/**
 * The API logger's redaction. Fastify logs through pino; this file gives
 * that logger two guards, so a credential or a personal-data field that
 * reaches a log call (a request's headers, an error carrying a request, a
 * body logged while debugging) is written as "[redacted]", never as itself.
 *
 * 1. Field names. Everything the logger writes as fields is checked with the
 *    trace mask's own name rule (isMaskedKey in trace-mask.ts): a field whose
 *    name ends like a credential (`token`, `secret`, `apiKey`, `privateKey`,
 *    `passphrase`, `Authorization`, `channelSecret` ...) or names personal
 *    data (`email`, `phone` ...) is replaced whole, at any depth and ignoring
 *    case, dashes and underscores. The logger calls that function rather than
 *    keeping a list of its own, so the two can never drift apart. Fields the
 *    trace mask leaves readable (`totalTokens`, `idempotencyKey`, `keyId`,
 *    `publicKey`) stay readable here too. The check covers:
 *    - the object passed to a log call (pino's `formatters.log`);
 *    - an error logged as `err`, after pino's standard error serializer has
 *      turned it into fields, including its own fields, the errors inside an
 *      AggregateError and errors nested in its fields;
 *    - the fields bound to a child logger, `log.child({ ... })` (pino's
 *      `onChild` hook rewrites the child's bound fields once, when it is made);
 *    - objects passed as `%j`, `%o` or `%O` arguments to a message
 *      (`log.info("sent %j", body)`), through pino's `logMethod` hook.
 *    Plain objects, arrays, errors and other class instances are all walked
 *    the way JSON writes them: an object with a `toJSON` method is checked as
 *    what that method returns, and Buffers and typed arrays are left alone.
 *    Not covered: field values are not scanned for patterns (the trace mask's
 *    second pass), so a credential inside a message string, or passed as a
 *    `%s` argument, is written as given; nor is `logger.setBindings` on a
 *    child logger.
 * 2. Header paths. pino's `redact` option still replaces the credential
 *    headers below wherever a request or response is logged. The name rule
 *    already catches these names; the paths stay as a second, independent
 *    guard on the place credentials most often travel.
 *
 * Logs are on the hot path, so the name check is one pass over the logged
 * object, stops at MAX_LOG_DEPTH levels, and copies an object or array only
 * when something inside it is replaced: a log line with nothing to hide is
 * passed on untouched. A field that refers back to an object it sits inside
 * is written as "[Circular]", as pino would. If reading a field throws (a
 * getter that fails), that logged field is written as "[unable to serialize]"
 * and the log call still succeeds. The `req` and `res` fields Fastify logs
 * are left to Fastify's own serializers, which write only the method, URL,
 * address and status code.
 */

import type { FastifyServerOptions } from "fastify";
import { stdSerializers, symbols, type LogFn, type SerializedError } from "pino";
import { isMaskedKey } from "./trace-mask.js";

export const REDACTED = "[redacted]";

/**
 * Nesting levels the name check walks. pino writes at most 5 levels below
 * each logged field (its `depthLimit`), so anything deeper is never written
 * anyway; a deeper object is still replaced, in case that limit is raised.
 */
const MAX_LOG_DEPTH = 8;
const TOO_DEEP = "[too deep]";
const CIRCULAR = "[Circular]";
const UNSERIALIZABLE = "[unable to serialize]";

/** pino's key for an error, which its error serializer handles (Fastify keeps the default). */
const ERROR_KEY = "err";
/** Fields Fastify's own serializers reduce to a fixed, credential-free set when they hold its request or reply. */
const SERIALIZED_KEYS = new Set(["req", "res"]);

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

/**
 * Every path pino redacts: the credential headers of a logged request,
 * response or headers object. No `*` wildcard paths: pino applies a leading
 * wildcard to every logged field, and with one a URL or other object with a
 * `toJSON` method was written as "[unable to serialize ...]". Headers one
 * level further down are caught by the name rule above.
 */
export const LOG_REDACT_PATHS: readonly string[] = CREDENTIAL_HEADERS.flatMap((header) => [
  headerPath("req.headers", header),
  headerPath("res.headers", header),
  headerPath("headers", header),
]);

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Binary data: JSON writes its bytes, never named fields, so there is nothing to check and much to walk. */
function isBinary(value: object): boolean {
  return ArrayBuffer.isView(value) || value instanceof ArrayBuffer;
}

/**
 * Returns the value with every field the trace mask would hide replaced by
 * "[redacted]". The same reference comes back when nothing is replaced.
 * `path` holds the objects above this one, to spot a field that points back
 * up. A field that throws when read makes this throw; the caller catches it.
 */
function redactValue(value: unknown, depth: number, path: object[]): unknown {
  if (value === null || typeof value !== "object") return value;
  if (path.includes(value)) return CIRCULAR;
  if (Array.isArray(value)) {
    if (depth >= MAX_LOG_DEPTH) return TOO_DEEP;
    path.push(value);
    let copy: unknown[] | undefined;
    for (let i = 0; i < value.length; i++) {
      const inner = redactValue(value[i], depth + 1, path);
      if (inner !== value[i]) {
        copy ??= value.slice();
        copy[i] = inner;
      }
    }
    path.pop();
    return copy ?? value;
  }
  if (!isPlainObject(value)) {
    if (isBinary(value)) return value;
    // JSON writes what toJSON returns (a Date's string, a URL's href, a class's chosen fields).
    const toJSON = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === "function") {
      const json: unknown = toJSON.call(value);
      if (json === value) return redactFields(value, depth, path);
      path.push(value);
      const redacted = redactValue(json, depth, path);
      path.pop();
      return redacted === json ? value : redacted;
    }
  }
  return redactFields(value, depth, path);
}

/**
 * Checks an object's own enumerable fields, which is what JSON writes for a
 * plain object, an error or any other class instance. A changed object comes
 * back as a plain copy of those fields, so the line written is the same but
 * for the hidden values.
 */
function redactFields(value: object, depth: number, path: object[]): unknown {
  if (depth >= MAX_LOG_DEPTH) return TOO_DEEP;
  const fields = value as Record<string, unknown>;
  path.push(value);
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(fields)) {
    const inner = fields[key];
    const next = isMaskedKey(key) ? REDACTED : redactValue(inner, depth + 1, path);
    if (next !== inner) {
      copy ??= { ...fields };
      copy[key] = next;
    }
  }
  path.pop();
  return copy ?? value;
}

/** One logged field, checked; a field that cannot be read is written as "[unable to serialize]". */
function redactField(key: string, value: unknown, path: object[]): unknown {
  if (isMaskedKey(key)) return REDACTED;
  const depth = path.length;
  try {
    return redactValue(value, 1, path);
  } catch {
    path.length = depth;
    return UNSERIALIZABLE;
  }
}

/**
 * pino's `formatters.log` (each logged object) and `formatters.bindings`
 * (the root logger's own fields). The `err` field is skipped here and checked
 * by redactError, after pino's error serializer has turned it into fields
 * (keeping its type and stack); Fastify's request and reply under `req` and
 * `res` are left to Fastify's serializers.
 */
export function redactLogObject(object: Record<string, unknown>): Record<string, unknown> {
  const path: object[] = [object];
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(object)) {
    const inner = object[key];
    if (key === ERROR_KEY) continue;
    if (
      SERIALIZED_KEYS.has(key) &&
      inner !== null &&
      typeof inner === "object" &&
      !isPlainObject(inner)
    ) {
      continue;
    }
    const next = redactField(key, inner, path);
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
  if (serialized === null || typeof serialized !== "object") return serialized;
  // Not an error (a plain object logged as `err`): pino passes it through, so check a copy.
  if ((serialized as unknown) === error) {
    return redactField("", error, []) as SerializedError;
  }
  // pino's serializer returns a fresh object of its own, so it is safe to change in place.
  const fields = serialized as unknown as Record<string, unknown>;
  const path: object[] = [fields];
  for (const key of Object.keys(fields)) {
    fields[key] = redactField(key, fields[key], path);
  }
  return serialized;
}

/**
 * pino's `logMethod` hook: an object passed as an argument to the message
 * (`log.info("sent %j", body)`) is written inside the message, where the
 * field check would not see it, so it is checked here. A call with no such
 * arguments goes straight through.
 */
function redactMessageArgs(this: unknown, args: Parameters<LogFn>, method: LogFn): void {
  const values = args as unknown[];
  const call = method as (...a: unknown[]) => void;
  if (values.length > 1) {
    // ("message %j", arg ...) or ({ fields }, "message %j", arg ...)
    const first = typeof values[0] === "string" ? 1 : 2;
    let copy: unknown[] | undefined;
    for (let i = first; i < values.length; i++) {
      const value = values[i];
      if (value === null || typeof value !== "object") continue;
      const next = redactField("", value, []);
      if (next !== value) {
        copy ??= values.slice();
        copy[i] = next;
      }
    }
    if (copy) return call.apply(this, copy);
  }
  return call.apply(this, values);
}

type BoundLogger = Record<symbol, unknown>;

/**
 * pino's `onChild` hook. pino writes a child logger's bound fields to text
 * once, when the child is made, and does not pass them through
 * `formatters.bindings`; so the fields this child added (the text after its
 * parent's) are read back and checked, and rewritten only when something in
 * them is hidden. Fastify makes a child per request with just its request id,
 * which passes through unchanged.
 */
function redactChildBindings(child: object): void {
  const logger = child as BoundLogger;
  const own = logger[symbols.chindingsSym];
  if (typeof own !== "string") return;
  const parent = Object.getPrototypeOf(child) as BoundLogger | null;
  const parentText = parent?.[symbols.chindingsSym];
  const inherited = typeof parentText === "string" && own.startsWith(parentText) ? parentText : "";
  const added = own.slice(inherited.length);
  if (added === "") return;
  let bound: Record<string, unknown>;
  try {
    bound = JSON.parse(`{${added.slice(1)}}`) as Record<string, unknown>;
  } catch {
    return;
  }
  const redacted = redactLogObject(bound);
  if (redacted === bound) return;
  logger[symbols.chindingsSym] = `${inherited},${JSON.stringify(redacted).slice(1, -1)}`;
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
    formatters: { log: redactLogObject, bindings: redactLogObject },
    serializers: { err: redactError },
    hooks: { logMethod: redactMessageArgs },
    onChild: redactChildBindings,
  };
}
