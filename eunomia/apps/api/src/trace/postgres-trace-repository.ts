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

  public async insertOnce(record: TraceRecord) {
    await this.ready();
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const inserted = await client.query(
        `insert into traces (trace_id, customer_id, intent, outcome, model, latency_ms, created_at, record)
         values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (trace_id) do nothing`,
        [
          record.traceId,
          record.customerId,
          record.intent,
          record.outcome,
          record.model,
          Math.round(record.latencyMs),
          record.createdAt,
          JSON.stringify(record),
        ],
      );
      if ((inserted.rowCount ?? 0) === 0) {
        await client.query("rollback");
        const existing = await this.get(record.traceId);
        return { record: existing ?? record, inserted: false };
      }
      for (const check of record.replyChecks ?? []) {
        await client.query(
          "insert into trace_checks (trace_id, verifier_id, passed) values ($1, $2, $3) on conflict do nothing",
          [record.traceId, check.verifierId, check.passed],
        );
      }
      await client.query("commit");
      return { record, inserted: true };
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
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
