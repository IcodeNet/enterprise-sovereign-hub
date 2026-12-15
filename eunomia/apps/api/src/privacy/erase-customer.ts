/**
 * Erase a customer everywhere (roadmap 19; owner decision on goals: erasure
 * inside a deletion request). One transaction across every table that
 * holds the customer, so an erasure is all or nothing:
 *
 * - deleted: conversations and their turns, partners' grants to act for
 *   the customer, goals (every version),
 *   feedback, traces and their check verdicts, handoffs, approvals,
 *   our record of platform writes (the platform keeps its own),
 *   challenges, and the chat replies kept for Idempotency-Key retries
 *   (shared/idempotent-replies.ts; they hold the customer's answers for up
 *   to ten minutes), and the customer's rate-limit count with the times of
 *   their recent turns (shared/rate-limit.ts);
 * - kept, and said so: the policy audit log. It is a hash chain holding
 *   ids and decisions only (no words of the customer); removing entries
 *   would break the chain. What a regulator expects there is the owner's
 *   decision (roadmap 19, data-protection impact assessment);
 * - outside: traces in Langfuse. Never wiped from here (the owner's rule);
 *   the report gives how many of the customer's traces to remove there.
 *
 * A dry run counts and deletes nothing; the default everywhere it is called.
 */
import type { Pool } from "pg";

/** Tables holding the customer, in delete order (children follow by cascade). */
const TABLES = [
  ["conversations", "customer_id"],
  ["public_conversations", "customer_id"],
  ["public_message_receipts", "customer_id"],
  // Which partners may act for the customer (issue #49): it names them, and an
  // erased customer is acted for by nobody until granted again.
  ["partner_customers", "customer_id"],
  ["customer_goals", "customer_id"],
  ["feedback", "customer_id"],
  ["traces", "customer_id"],
  ["handoffs", "customer_id"],
  ["approvals", "customer_id"],
  ["platform_writes", "customer_id"],
  ["challenges", "customer_id"],
  ["idempotent_replies", "customer_id"],
  // The customer's rate-limit count and the times of their recent turns
  // (shared/rate-limit.ts). Only the customer scope: platform key rows hold key ids.
  ["rate_limit_hits", "subject_id", "limit_scope = 'customer'"],
  ["rate_limit_windows", "subject_id", "limit_scope = 'customer'"],
] as const satisfies ReadonlyArray<readonly [string, string, string?]>;

/** The rows of one table that belong to the customer ($1). */
function whereCustomer(entry: (typeof TABLES)[number]): string {
  const [, column, scope] = entry as readonly [string, string, string?];
  return scope ? `${column} = $1 and ${scope}` : `${column} = $1`;
}

export interface ErasureReport {
  customerId: string;
  dryRun: boolean;
  /** Rows per table, found (dry run) or deleted. */
  rows: Record<string, number>;
  /** Kept on purpose, and why. */
  kept: Array<{ table: string; rows: number; why: string }>;
  /** The customer's traces to remove in Langfuse by id (never done from here). */
  langfuseTraces: number;
}

async function tableExists(pool: Pool, table: string): Promise<boolean> {
  const result = await pool.query("select to_regclass($1) is not null as present", [table]);
  return Boolean(result.rows[0]?.present);
}

export async function eraseCustomer(
  pool: Pool,
  customerId: string,
  options: { dryRun: boolean },
): Promise<ErasureReport> {
  const present = new Map<string, boolean>();
  for (const [table] of TABLES) present.set(table, await tableExists(pool, table));
  const auditPresent = await tableExists(pool, "policy_audit");

  const client = await pool.connect();
  try {
    await client.query("begin");
    const rows: Record<string, number> = {};
    let langfuseTraces = 0;
    if (present.get("traces")) {
      const traces = await client.query(
        "select count(*)::int as n from traces where customer_id = $1",
        [customerId],
      );
      langfuseTraces = traces.rows[0].n;
    }
    for (const entry of TABLES) {
      const [table] = entry;
      if (!present.get(table)) {
        rows[table] = 0;
        continue;
      }
      const where = whereCustomer(entry);
      const result = options.dryRun
        ? await client.query(`select count(*)::int as n from ${table} where ${where}`, [customerId])
        : await client.query(`delete from ${table} where ${where}`, [customerId]);
      rows[table] = options.dryRun ? result.rows[0].n : (result.rowCount ?? 0);
    }
    const audit = auditPresent
      ? (
          await client.query("select count(*)::int as n from policy_audit where customer_id = $1", [
            customerId,
          ])
        ).rows[0].n
      : 0;
    await client.query(options.dryRun ? "rollback" : "commit");
    return {
      customerId,
      dryRun: options.dryRun,
      rows,
      kept: [
        {
          table: "policy_audit",
          rows: audit,
          why: "a hash chain of ids and decisions (no customer words); removing entries breaks it; the owner decides what a regulator expects",
        },
      ],
      langfuseTraces,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
