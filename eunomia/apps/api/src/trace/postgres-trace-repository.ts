/**
 * Traces in Postgres (roadmap 11a, owner 2026-11-06: history, feedback and
 * scores in our own store). One row per turn in `traces`: the whole record
 * as JSON, and the columns a query filters on (customer, intent, outcome,
 * model, latency, time). Every check verdict is also a row of
 * `trace_checks`, so "how often did the grounding check fail this week?" is
 * a query here, not a call to Langfuse. Prompts and replies are never kept
 * here (they go to Langfuse, masked), as in the file store.
 */
import type { Pool } from "pg";
import type { TraceRecord, TraceRepository } from "./store.js";
import { runMigration } from "../shared/postgres-migrate.js";

export const TRACES_SCHEMA = `
create table if not exists traces (
  trace_id text primary key,
  customer_id text not null,
  intent text not null,
  outcome text not null,
  model text,
  latency_ms integer not null,
  created_at timestamptz not null,
  record jsonb not null,
  schema_version integer not null default 1
);
create index if not exists traces_customer on traces (customer_id, created_at);
create index if not exists traces_model on traces (model) where model is not null;
create table if not exists trace_checks (
  trace_id text not null references traces (trace_id) on delete cascade,
  verifier_id text not null,
  passed boolean not null,
  primary key (trace_id, verifier_id)
);
`;

export class PostgresTraceRepository implements TraceRepository {
  private migrated: Promise<void> | null = null;

  public constructor(private readonly pool: Pool) {}

  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, TRACES_SCHEMA).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  /**
   * Keeps the trace and its check verdicts in **one statement**, so one round
   * trip to the database (E11, doc 21 section 4, item 2). A round trip is
   * the API sending a statement and waiting for the answer before it can
   * send the next; each costs the API's single JavaScript thread a network
   * write, so fewer of them leave it more time for turns. Before, this was
   * `begin`, the trace, one insert per check verdict and `commit`.
   *
   * The statement is a CTE (a "common table expression": `with name as (...)`
   * steps, here two inserts, run as one statement). One statement is atomic
   * on its own: either the trace and all its verdicts are kept, or, if any
   * part fails, nothing is, as the transaction did. The verdicts are only
   * inserted for a trace this statement inserted (`kept`), so a trace id
   * already kept changes nothing and its stored record comes back
   * (`existing`, read in the same statement; it does not see the row this
   * statement inserts). A verifier listed twice keeps its first verdict, as
   * the per-row `on conflict do nothing` did.
   */
  public async insertOnce(record: TraceRecord) {
    await this.ready();
    const checks = firstVerdictPerVerifier(record.replyChecks ?? []);
    const result = await this.pool.query<{ inserted: boolean; existing: TraceRecord | null }>(
      `with kept as (
         insert into traces (trace_id, customer_id, intent, outcome, model, latency_ms, created_at, record)
         values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (trace_id) do nothing
         returning trace_id
       ), checks as (
         insert into trace_checks (trace_id, verifier_id, passed)
         select kept.trace_id, verdict.verifier_id, verdict.passed
         from kept cross join unnest($9::text[], $10::boolean[]) as verdict (verifier_id, passed)
         on conflict do nothing
       )
       select exists (select 1 from kept) as inserted,
              (select record from traces where trace_id = $1) as existing`,
      [
        record.traceId,
        record.customerId,
        record.intent,
        record.outcome,
        record.model,
        Math.round(record.latencyMs),
        record.createdAt,
        JSON.stringify(record),
        checks.map((check) => check.verifierId),
        checks.map((check) => check.passed),
      ],
    );
    const row = result.rows[0];
    if (row?.inserted) return { record, inserted: true };
    // Kept by another write that finished after this statement began: its
    // row is not in this statement's view, so read it now.
    const existing = row?.existing ?? (await this.get(record.traceId));
    return { record: existing ?? record, inserted: false };
  }

  public async get(traceId: string): Promise<TraceRecord | null> {
    await this.ready();
    const result = await this.pool.query<{ record: TraceRecord }>(
      "select record from traces where trace_id = $1",
      [traceId],
    );
    return result.rows[0]?.record ?? null;
  }

  public async modelLatencies() {
    await this.ready();
    const result = await this.pool.query<{ model: string; latency_ms: number }>(
      "select model, latency_ms from traces where model is not null",
    );
    return result.rows.map((row) => ({ model: row.model, latencyMs: row.latency_ms }));
  }
}

/** One verdict per verifier, the first given, in the order given. */
function firstVerdictPerVerifier(
  checks: NonNullable<TraceRecord["replyChecks"]>,
): NonNullable<TraceRecord["replyChecks"]> {
  const seen = new Set<string>();
  return checks.filter((check) => {
    if (seen.has(check.verifierId)) return false;
    seen.add(check.verifierId);
    return true;
  });
}
