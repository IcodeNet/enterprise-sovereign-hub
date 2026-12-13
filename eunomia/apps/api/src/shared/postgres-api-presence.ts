/**
 * "An API server is running", as a lock in PostgreSQL rather than a guess from
 * its connections. Each API server holds one dedicated connection (not one of
 * its pool's, which PostgreSQL's client drops when idle) for its whole life and
 * takes a shared advisory lock on it. An advisory lock is a number any program
 * may lock by agreement; many holders may share it, and it is released the
 * moment the connection ends, however the server stops. `platform-key
 * move-legacy` asks for the same number exclusively: it succeeds only when no
 * server holds it, even a server that has served nothing for hours.
 *
 * Only servers running this version take the lock; an older server is not
 * seen, so stop those by hand first (docs/public-api.md).
 *
 * The numbers in use (they only have to differ from each other):
 *   4_242_006  policy-audit chain appends (policy-audit/postgres-policy-audit-store.ts)
 *   4_242_007  table creation at start-up (shared/postgres-migrate.ts)
 *   4_242_008  an API server is running (this file)
 */
import pg from "pg";

export const API_PRESENCE_LOCK = 4_242_008;

export interface ApiPresence {
  /** Ends the connection, which releases the lock. */
  release(): Promise<void>;
}

/** Connects and takes the shared lock; throws if the database cannot be reached. */
export async function holdApiPresence(connectionString: string): Promise<ApiPresence> {
  const client = new pg.Client({ connectionString, keepAlive: true });
  // A dropped connection loses the lock; the server keeps serving (its pool is separate).
  client.on("error", () => undefined);
  await client.connect();
  try {
    await client.query("select pg_advisory_lock_shared($1)", [API_PRESENCE_LOCK]);
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
  return { release: () => client.end() };
}
