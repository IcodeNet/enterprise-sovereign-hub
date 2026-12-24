/**
 * Approvals in Postgres (roadmap 11a): a request waiting for a reviewer,
 * the decision and what ran. Two guards the record file could not give
 * across several servers: one pending request per customer and key (a
 * unique index), and an update applied only if the request is still in
 * the state it was read in, so two reviewers cannot both decide it.
 */
import type { Pool } from "pg";
import type {
  ApprovalRecord,
  ApprovalRepository,
  ApprovalStatus,
  ApprovalUpdate,
  PendingApprovalList,
  StuckExecutingCount,
} from "./store.js";
import { runMigration } from "../shared/postgres-migrate.js";

export const APPROVALS_SCHEMA = `
create table if not exists approvals (
  approval_id text primary key,
  customer_id text not null,
  idempotency_key text not null,
  status text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null,
  record jsonb not null,
  schema_version integer not null default 1
);
create unique index if not exists approvals_one_pending
  on approvals (customer_id, idempotency_key) where status = 'pending';
create index if not exists approvals_executing
  on approvals (approval_id) where status = 'executing';
`;

export class PostgresApprovalRepository
  implements ApprovalRepository, PendingApprovalList, StuckExecutingCount
{
  private migrated: Promise<void> | null = null;

  public constructor(private readonly pool: Pool) {}

  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, APPROVALS_SCHEMA).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async findPending(customerId: string, idempotencyKey: string, nowIso: string) {
    await this.ready();
    const result = await this.pool.query<{ record: ApprovalRecord }>(
      `select record from approvals where customer_id = $1 and idempotency_key = $2
         and status = 'pending' and expires_at > $3`,
      [customerId, idempotencyKey, nowIso],
    );
    return result.rows[0]?.record ?? null;
  }

  /** The reviewer queue (doc 23, item 5): live pending requests, oldest first. Read only. */
  public async listPending(nowIso: string, limit: number) {
    await this.ready();
    const result = await this.pool.query<{ record: ApprovalRecord }>(
      `select record from approvals where status = 'pending' and expires_at > $1
         order by created_at, approval_id limit $2`,
      [nowIso, limit],
    );
    return result.rows.map((row) => row.record);
  }

  /**
   * Requests still "executing" with a claim older than `beforeIso`, or with
   * no claim time at all (claimed before that field existed). Read only.
   * Every server runs this every few minutes, so it reads the small partial
   * index `approvals_executing` (only the "executing" rows) instead of
   * scanning the whole table (issue #234).
   */
  public async countExecutingBefore(beforeIso: string) {
    await this.ready();
    const result = await this.pool.query<{ count: string }>(
      `select count(*) as count from approvals where status = 'executing'
         and (record->>'executionStartedAt' is null
              or (record->>'executionStartedAt')::timestamptz < $1::timestamptz)`,
      [beforeIso],
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  public async insert(record: ApprovalRecord) {
    await this.ready();
    /**
     * A pending request for the same key that expired is closed first, so
     * the unique index only ever guards live requests.
     */
    await this.pool.query(
      `update approvals set status = 'expired', record = jsonb_set(record, '{status}', '"expired"')
       where customer_id = $1 and idempotency_key = $2 and status = 'pending' and expires_at <= $3`,
      [record.customerId, record.idempotencyKey, record.createdAt],
    );
    const inserted = await this.pool.query(
      `insert into approvals (approval_id, customer_id, idempotency_key, status, expires_at, created_at, record)
       values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing`,
      [
        record.approvalId,
        record.customerId,
        record.idempotencyKey,
        record.status,
        record.expiresAt,
        record.createdAt,
        JSON.stringify(record),
      ],
    );
    if ((inserted.rowCount ?? 0) > 0) return record;
    // Another server made the pending request for this key a moment ago: that one stands.
    return (
      (await this.findPending(record.customerId, record.idempotencyKey, record.createdAt)) ?? record
    );
  }

  public async get(approvalId: string) {
    await this.ready();
    const result = await this.pool.query<{ record: ApprovalRecord }>(
      "select record from approvals where approval_id = $1",
      [approvalId],
    );
    return result.rows[0]?.record ?? null;
  }

  /**
   * One statement: the row changes only if its status is still `expected`, so
   * of several servers making the same change, exactly one is told `applied`.
   * This is how an approved request is claimed for running ("approved" to
   * "executing") and how its result is recorded ("executing" to "executed" or
   * "failed"). The status column is plain text, so "executing" needed no
   * table change. With `expectedClaimId`, the row must also hold that claim
   * id in its record, so only the server that claimed a run records its result.
   */
  public async update(
    updated: ApprovalRecord,
    expected: ApprovalStatus,
    expectedClaimId?: string,
  ): Promise<ApprovalUpdate> {
    await this.ready();
    const result = await this.pool.query<{ record: ApprovalRecord }>(
      `update approvals set status = $2, record = $3 where approval_id = $1 and status = $4
         and ($5::text is null or record->>'executionClaimId' = $5::text)
       returning record`,
      [
        updated.approvalId,
        updated.status,
        JSON.stringify(updated),
        expected,
        expectedClaimId ?? null,
      ],
    );
    const stored = result.rows[0]?.record;
    if (stored !== undefined) return { record: stored, applied: true };
    return { record: (await this.get(updated.approvalId)) ?? updated, applied: false };
  }
}
