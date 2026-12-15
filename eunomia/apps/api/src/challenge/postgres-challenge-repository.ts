/**
 * Customer challenges of an answer, in Postgres (roadmap 11a). One
 * challenge per customer, turn, reason and action (a unique index, so a
 * double submit from two servers still makes one); the record as JSON.
 */
import type { Pool } from "pg";
import type { ChallengeRecord, ChallengeRepository } from "./store.js";
import { runMigration } from "../shared/postgres-migrate.js";

export const CHALLENGES_SCHEMA = `
create table if not exists challenges (
  challenge_id text primary key,
  customer_id text not null,
  trace_id text not null,
  reason text not null,
  requested_action text not null,
  status text not null,
  created_at timestamptz not null,
  record jsonb not null,
  schema_version integer not null default 1,
  unique (customer_id, trace_id, reason, requested_action)
);
`;

export class PostgresChallengeRepository implements ChallengeRepository {
  private migrated: Promise<void> | null = null;

  public constructor(private readonly pool: Pool) {}

  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, CHALLENGES_SCHEMA).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async findSame(
    key: Pick<ChallengeRecord, "customerId" | "traceId" | "reason" | "requestedAction">,
  ) {
    await this.ready();
    const result = await this.pool.query<{ record: ChallengeRecord }>(
      `select record from challenges where customer_id = $1 and trace_id = $2 and reason = $3
         and requested_action = $4`,
      [key.customerId, key.traceId, key.reason, key.requestedAction],
    );
    return result.rows[0]?.record ?? null;
  }

  public async insert(record: ChallengeRecord) {
    await this.ready();
    const inserted = await this.pool.query(
      `insert into challenges (challenge_id, customer_id, trace_id, reason, requested_action, status, created_at, record)
       values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict do nothing`,
      [
        record.challengeId,
        record.customerId,
        record.traceId,
        record.reason,
        record.requestedAction,
        record.status,
        record.createdAt,
        JSON.stringify(record),
      ],
    );
    if ((inserted.rowCount ?? 0) > 0) return record;
    // Another server made the same challenge a moment ago: that one stands.
    return (await this.findSame(record)) ?? record;
  }

  public async update(record: ChallengeRecord) {
    await this.ready();
    await this.pool.query(
      "update challenges set status = $2, record = $3 where challenge_id = $1",
      [record.challengeId, record.status, JSON.stringify(record)],
    );
  }

  public async get(challengeId: string) {
    await this.ready();
    const result = await this.pool.query<{ record: ChallengeRecord }>(
      "select record from challenges where challenge_id = $1",
      [challengeId],
    );
    return result.rows[0]?.record ?? null;
  }

  public async list(customerId: string | null) {
    await this.ready();
    const result =
      customerId === null
        ? await this.pool.query<{ record: ChallengeRecord }>(
            "select record from challenges order by created_at",
          )
        : await this.pool.query<{ record: ChallengeRecord }>(
            "select record from challenges where customer_id = $1 order by created_at",
            [customerId],
          );
    return result.rows.map((row) => row.record);
  }
}
