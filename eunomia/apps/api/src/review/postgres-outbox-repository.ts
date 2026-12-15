/**
 * The review outbox in Postgres (roadmap 11a): requests and scores waiting
 * to reach Langfuse survive a restart and are shared by every server. A
 * flush claims the due entries in one statement (for a minute) before
 * sending them, so two servers never send the same entry at once; a server
 * that dies mid-flush leaves its claim to lapse, and the entry is tried
 * again.
 */
import type { Pool } from "pg";
import type { OutboxEntry, OutboxRepository } from "./review-outbox.js";
import { runMigration } from "../shared/postgres-migrate.js";

export const OUTBOX_SCHEMA = `
create table if not exists review_outbox (
  id text primary key,
  kind text not null,
  trace_id text not null,
  score_id text,
  entry jsonb not null,
  next_attempt_at timestamptz,
  rejected_at timestamptz,
  claimed_until timestamptz,
  created_at timestamptz not null
);
create unique index if not exists review_outbox_one_per_item
  on review_outbox (kind, trace_id, coalesce(score_id, ''));
`;

/** How long a claim holds: longer than a flush, short enough that a dead server's claim lapses. */
const CLAIM_MS = 60_000;

export class PostgresOutboxRepository implements OutboxRepository {
  private migrated: Promise<void> | null = null;

  public constructor(private readonly pool: Pool) {}

  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, OUTBOX_SCHEMA).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async enqueue(
    item: Pick<OutboxEntry, "kind" | "traceId" | "score">,
    newId: () => string,
    now: Date,
  ) {
    await this.ready();
    const entry: OutboxEntry = { id: newId(), ...item, createdAt: now.toISOString(), attempts: 0 };
    /**
     * One entry per item: a newer score for the same score id replaces the
     * waiting one's score (a changed vote sends the latest only).
     */
    const result = await this.pool.query<{ id: string }>(
      `insert into review_outbox (id, kind, trace_id, score_id, entry, created_at)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (kind, trace_id, coalesce(score_id, '')) do update
         set entry = case when excluded.score_id is null then review_outbox.entry
                          else jsonb_set(review_outbox.entry, '{score}', excluded.entry->'score') end
       returning id`,
      [
        entry.id,
        entry.kind,
        entry.traceId,
        entry.score?.id ?? null,
        JSON.stringify(entry),
        entry.createdAt,
      ],
    );
    return result.rows[0]!.id;
  }

  public async claimDue(now: Date) {
    await this.ready();
    const result = await this.pool.query<{ entry: OutboxEntry }>(
      `update review_outbox set claimed_until = $2
       where id in (
         select id from review_outbox
         where rejected_at is null
           and (next_attempt_at is null or next_attempt_at <= $1)
           and (claimed_until is null or claimed_until <= $1)
         order by created_at
         for update skip locked
       )
       returning entry`,
      [now.toISOString(), new Date(now.getTime() + CLAIM_MS).toISOString()],
    );
    return result.rows
      .map((row) => row.entry)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  public async delivered(id: string) {
    await this.ready();
    await this.pool.query("delete from review_outbox where id = $1", [id]);
  }

  public async failed(entry: OutboxEntry) {
    await this.ready();
    await this.pool.query(
      `update review_outbox set entry = $2, next_attempt_at = $3, rejected_at = $4, claimed_until = null
       where id = $1`,
      [entry.id, JSON.stringify(entry), entry.nextAttemptAt ?? null, entry.rejectedAt ?? null],
    );
  }

  public async release(ids: string[]) {
    await this.ready();
    await this.pool.query("update review_outbox set claimed_until = null where id = any($1)", [
      ids,
    ]);
  }

  public async waiting(id: string) {
    await this.ready();
    const result = await this.pool.query("select 1 from review_outbox where id = $1", [id]);
    return (result.rowCount ?? 0) > 0;
  }

  public async all() {
    await this.ready();
    const result = await this.pool.query<{ entry: OutboxEntry }>(
      "select entry from review_outbox order by created_at",
    );
    return result.rows.map((row) => row.entry);
  }
}
