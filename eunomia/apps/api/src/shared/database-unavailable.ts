/**
 * Tells "the database cannot be reached right now" apart from every other
 * database error (E11, doc 19 section 4, item 4).
 *
 * A turn whose trace cannot be written because the database is down, being
 * restarted or not answering is not served, and the customer is told to try
 * again shortly (503 with Retry-After). Any other failure, such as a
 * constraint violation (the data broke a rule of the table) or a bug, is not
 * something a retry fixes, so it stays the generic 500.
 *
 * Only what the `pg` library and Node.js really raise is recognised:
 * - Node.js network error codes: the connection was refused, reset or timed
 *   out, the host could not be reached or its name not looked up;
 * - PostgreSQL SQLSTATE codes (the five-character error codes PostgreSQL
 *   gives every error): class 08 "connection exception" (except 08P01,
 *   a protocol violation, which is a bug), the 57P0x "the
 *   server is shutting down or starting up" codes, 53300 "too many
 *   connections", and 57014 "statement cancelled" (the statement time limit,
 *   `statement_timeout` in server.ts, ran out);
 * - `pg` and `pg-pool` messages that carry no code: a connection ended while
 *   in use, a connection or query that took too long, a pool already closed.
 */

/** Node.js network error codes that mean the database server could not be reached. */
const NETWORK_CODES = new Set([
  "ECONNREFUSED", // nothing listens on the database's port: it is stopped
  "ECONNRESET", // the database server dropped the connection
  "EPIPE", // written to a connection the server had already closed
  "ETIMEDOUT", // the network gave up waiting
  "EHOSTUNREACH", // no route to the database's host
  "ENETUNREACH", // no route to the database's network
  "ENOTFOUND", // the database's host name could not be looked up
  "EAI_AGAIN", // the host name lookup failed for now
]);

/** PostgreSQL SQLSTATE codes (outside class 08) that mean "not available now". */
const UNAVAILABLE_SQLSTATES = new Set([
  "57P01", // admin_shutdown: the server is stopping ("terminating connection due to administrator command")
  "57P02", // crash_shutdown: the server is restarting after another process crashed
  "57P03", // cannot_connect_now: the server is starting up or shutting down
  "53300", // too_many_connections: every connection slot is taken
  "57014", // query_canceled: here, the statement time limit ran out
]);

/** SQLSTATE class 08, "connection exception" (08000, 08003, 08006, 08001, 08004, ...). */
const CONNECTION_EXCEPTION_CLASS = "08";

/**
 * The one class 08 code that is not an outage: 08P01 "protocol violation"
 * means the client and server disagreed about a message, which is a fault to
 * fix (a bug or a broken driver), so a retry would not help: it stays a 500.
 */
const PROTOCOL_VIOLATION = "08P01";

/** Messages `pg` and `pg-pool` raise with no code when a connection is lost or too slow. */
const UNAVAILABLE_MESSAGES = [
  /^Connection terminated/, // "... unexpectedly", "... due to connection timeout"
  /^timeout exceeded when trying to connect$/, // pg-pool: no connection within connectionTimeoutMillis
  /^Query read timeout$/, // pg: no answer within query_timeout
  /^timeout expired$/, // pg: connecting took longer than connectionTimeoutMillis
  /^Client has encountered a connection error and is not queryable$/,
  /^Client was closed and is not queryable$/,
  /^Cannot use a pool after calling end on the pool$/,
];

/** How deep to follow `cause` and an AggregateError's `errors`; a loop cannot hang the check. */
const MAX_DEPTH = 4;

/**
 * True when `error` says the database could not be reached or did not answer
 * in time; false for every other error, including any other PostgreSQL error.
 * Follows `cause` (pg wraps a connection timeout) and an AggregateError's
 * `errors` (Node.js raises one when every address of a host refuses).
 */
export function isDatabaseUnavailableError(error: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH || typeof error !== "object" || error === null) return false;
  const { code, message, cause, errors } = error as {
    code?: unknown;
    message?: unknown;
    cause?: unknown;
    errors?: unknown;
  };
  if (typeof code === "string") {
    if (NETWORK_CODES.has(code) || UNAVAILABLE_SQLSTATES.has(code)) return true;
    const connectionException = code.length === 5 && code.startsWith(CONNECTION_EXCEPTION_CLASS);
    if (connectionException && code !== PROTOCOL_VIOLATION) return true;
  }
  if (typeof message === "string" && UNAVAILABLE_MESSAGES.some((pattern) => pattern.test(message)))
    return true;
  if (isDatabaseUnavailableError(cause, depth + 1)) return true;
  return (
    Array.isArray(errors) && errors.some((inner) => isDatabaseUnavailableError(inner, depth + 1))
  );
}
