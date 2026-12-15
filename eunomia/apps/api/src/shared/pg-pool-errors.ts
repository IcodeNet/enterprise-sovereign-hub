/**
 * Keeps a lost database connection from stopping the whole server.
 *
 * The `pg` library reports a connection that the database ends (a restart, a
 * stop, an administrator) as an 'error' event. Node treats an 'error' event
 * with no listener as an uncaught error and stops the process. pg-pool listens
 * on idle connections itself (its pool-level 'error' event), but not on a
 * connection a store has checked out with `pool.connect()` for a transaction.
 * When the database went away mid-transaction, that connection's 'error' had
 * no listener and the API stopped (E11 database fault script, doc 19 item 14).
 *
 * Every connection the pool opens gets a listener here, so the loss is logged
 * and the query in flight fails on its own; readiness reports the database as
 * down and the server recovers when it returns.
 */
import type pg from "pg";

/** The part of a logger this needs (Fastify's and pino's loggers both fit). */
export interface PoolErrorLog {
  warn(details: { err: unknown }, message: string): void;
}

export const IDLE_CONNECTION_LOST = "idle database connection lost";
export const CHECKED_OUT_CONNECTION_LOST = "database connection lost while in use";

export function watchPoolErrors(pool: pg.Pool, log: PoolErrorLog): void {
  pool.on("error", (error) => log.warn({ err: error }, IDLE_CONNECTION_LOST));
  pool.on("connect", (client) => {
    client.on("error", (error) => log.warn({ err: error }, CHECKED_OUT_CONNECTION_LOST));
  });
}
