/**
 * Customer votes in Postgres (roadmap 11a, owner 2026-11-06: feedback and
 * scores in our own store, not only in Langfuse). One row per customer and
 * turn, the latest vote winning; the turn is named by its trace id, so a
 * vote never rewrites the turn it is about (`conversation_turns` stays as
 * served). The previous vote is returned so the service knows whether the
 * turn has already been queued for review.
 */
import type { Pool } from "pg";
import type { FeedbackRecord, FeedbackStore } from "./feedback.js";
import { runMigration } from "../shared/postgres-migrate.js";

export const FEEDBACK_SCHEMA = `
create table if not exists feedback (
  customer_id text not null,
  trace_id text not null,
  rating text not null check (rating in ('up', 'down')),
  reason text,
  comment text,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  schema_version integer not null default 1,
  primary key (customer_id, trace_id)
);
create index if not exists feedback_trace on feedback (trace_id);
`;

interface Row {
  customer_id: string;
  trace_id: string;
  rating: FeedbackRecord["rating"];
  reason: FeedbackRecord["reason"] | null;
  comment: string | null;
  created_at: Date;
  updated_at: Date;
}

const toRecord = (row: Row): FeedbackRecord => ({
  customerId: row.customer_id,
  traceId: row.trace_id,
  rating: row.rating,
  ...(row.reason ? { reason: row.reason } : {}),
  ...(row.comment ? { comment: row.comment } : {}),
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

export class PostgresFeedbackStore implements FeedbackStore {
  private migrated: Promise<void> | null = null;

  public constructor(private readonly pool: Pool) {}

  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, FEEDBACK_SCHEMA).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async upsert(input: Omit<FeedbackRecord, "createdAt">): Promise<FeedbackRecord | null> {
    await this.ready();
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const before = await client.query<Row>(
        "select * from feedback where customer_id = $1 and trace_id = $2 for update",
        [input.customerId, input.traceId],
      );
      await client.query(
        `insert into feedback (customer_id, trace_id, rating, reason, comment, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $6)
         on conflict (customer_id, trace_id) do update
           set rating = excluded.rating, reason = excluded.reason, comment = excluded.comment,
               updated_at = excluded.updated_at`,
        [
          input.customerId,
          input.traceId,
          input.rating,
          input.reason ?? null,
          input.comment ?? null,
          input.updatedAt,
        ],
      );
      await client.query("commit");
      return before.rows[0] ? toRecord(before.rows[0]) : null;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Every vote on one turn (the developer view and the review loop read them). */
  public async forTrace(traceId: string): Promise<FeedbackRecord[]> {
    await this.ready();
    const result = await this.pool.query<Row>("select * from feedback where trace_id = $1", [
      traceId,
    ]);
    return result.rows.map(toRecord);
  }
}
