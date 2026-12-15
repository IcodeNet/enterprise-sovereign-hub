import type { Pool } from "pg";

/**
 * A lock id that every table-creating step takes first (any fixed number; it
 * only has to be the same everywhere). Not 4_242_006: that one guards appends
 * to the policy audit chain (policy-audit/postgres-policy-audit-store.ts).
 */
const MIGRATION_LOCK = 4_242_007;

/**
 * Runs a store's "create table if not exists ..." statements so that two
 * servers starting at the same moment on an empty database don't collide.
 *
 * Without this, both see that a table is missing and both try to create it;
 * PostgreSQL then refuses the second with a duplicate-key error on its own
 * catalogue (pg_type), and that server fails to start. Here the statements go
 * to PostgreSQL as one message, which it runs as one transaction, and the
 * first statement takes a lock held until that transaction ends: the second
 * server waits, then finds the tables already there.
 */
export async function runMigration(pool: Pick<Pool, "query">, statements: string): Promise<void> {
  await pool.query(`select pg_advisory_xact_lock(${MIGRATION_LOCK});\n${statements}`);
}
