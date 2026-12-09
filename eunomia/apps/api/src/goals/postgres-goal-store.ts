/**
 * Goals in Postgres (decision 0001, revised 2026-11-04): local Docker
 * (pnpm db:up) in development, Neon's London region (aws-eu-west-2) for the
 * cloud demo. One row per version. A partial unique index allows only one
 * goal in force per customer, so two changes at once cannot both stand; the
 * change itself is one transaction (close the old, insert the new).
 */
import type { Pool, PoolClient } from "pg";
import { maskText } from "../trace/trace-mask.js";
import {
  GOAL_CARD_VERSION,
  type GoalInput,
  type GoalRecord,
  type GoalStore,
} from "./goal-store.js";
import { runMigration } from "../shared/postgres-migrate.js";

export const GOALS_SCHEMA = `
create table if not exists customer_goals (
  goal_id uuid primary key,
  customer_id text not null,
  version integer not null,
  card_version text not null,
  purpose text not null,
  note text,
  target_minor_units bigint not null check (target_minor_units > 0),
  target_date date not null,
  access_need text not null,
  risk_profile text not null,
  include_isa boolean not null,
  source text not null check (source in ('stated', 'confirmed')),
  from_trace_id text,
  valid_from timestamptz not null,
  valid_to timestamptz,
  ended_by text check (ended_by in ('changed', 'withdrawn')),
  unique (customer_id, version)
);
-- Goals stated on the card outside a chat turn have no trace (2026-11-04).
alter table customer_goals alter column from_trace_id drop not null;
create unique index if not exists customer_goals_one_in_force
  on customer_goals (customer_id) where valid_to is null;
`;

interface Row {
  goal_id: string;
  customer_id: string;
  version: number;
  card_version: string;
  purpose: GoalRecord["purpose"];
  note: string | null;
  target_minor_units: string;
  target_date: string;
  access_need: GoalRecord["accessNeed"];
  risk_profile: GoalRecord["riskProfile"];
  include_isa: boolean;
  source: GoalRecord["source"];
  from_trace_id: string | null;
  valid_from: Date;
  valid_to: Date | null;
  ended_by: GoalRecord["endedBy"];
}

const SELECT = `select goal_id, customer_id, version, card_version, purpose, note,
  target_minor_units, to_char(target_date, 'YYYY-MM-DD') as target_date, access_need,
  risk_profile, include_isa, source, from_trace_id, valid_from, valid_to, ended_by
  from customer_goals`;

function toRecord(row: Row): GoalRecord {
  return {
    goalId: row.goal_id,
    customerId: row.customer_id,
    version: row.version,
    cardVersion: row.card_version,
    purpose: row.purpose,
    ...(row.note ? { note: row.note } : {}),
    targetMinorUnits: Number(row.target_minor_units),
    targetDate: row.target_date,
    accessNeed: row.access_need,
    riskProfile: row.risk_profile,
    includeIsa: row.include_isa,
    source: row.source,
    ...(row.from_trace_id ? { fromTraceId: row.from_trace_id } : {}),
    validFrom: row.valid_from.toISOString(),
    validTo: row.valid_to ? row.valid_to.toISOString() : null,
    endedBy: row.ended_by,
  };
}

export class PostgresGoalStore implements GoalStore {
  private migrated: Promise<void> | null = null;

  public constructor(private readonly pool: Pool) {}

  public async migrate(): Promise<void> {
    await runMigration(this.pool, GOALS_SCHEMA);
  }

  /**
   * Creates the table once; every call waits for it, so a request at start-up
   * never meets a missing table. A failed attempt is forgotten, so the next
   * call tries again: Postgres down at start-up no longer means every goal
   * call fails until the server restarts (found 2026-11-05).
   */
  public ready(): Promise<void> {
    this.migrated ??= this.migrate().catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async current(customerId: string) {
    await this.ready();
    const { rows } = await this.pool.query<Row>(
      `${SELECT} where customer_id = $1 and valid_to is null`,
      [customerId],
    );
    return rows[0] ? toRecord(rows[0]) : null;
  }

  public async set(customerId: string, input: GoalInput, at: string, goalId: string) {
    await this.ready();
    return this.transaction(async (client) => {
      // Serialise changes for one customer, so the version number cannot be taken twice.
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [customerId]);
      await client.query(
        "update customer_goals set valid_to = $2, ended_by = 'changed' where customer_id = $1 and valid_to is null",
        [customerId, at],
      );
      const { rows } = await client.query<Row>(
        `insert into customer_goals (goal_id, customer_id, version, card_version, purpose, note,
           target_minor_units, target_date, access_need, risk_profile, include_isa, source,
           from_trace_id, valid_from)
         values ($1, $2, (select coalesce(max(version), 0) + 1 from customer_goals where customer_id = $2),
           $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         returning goal_id`,
        [
          goalId,
          customerId,
          GOAL_CARD_VERSION,
          input.purpose,
          input.note ? maskText(input.note) : null,
          input.targetMinorUnits,
          input.targetDate,
          input.accessNeed,
          input.riskProfile,
          input.includeIsa,
          input.source,
          input.fromTraceId ?? null,
          at,
        ],
      );
      const created = await client.query<Row>(`${SELECT} where goal_id = $1`, [rows[0]!.goal_id]);
      return toRecord(created.rows[0]!);
    });
  }

  public async withdraw(customerId: string, at: string) {
    await this.ready();
    const result = await this.pool.query(
      "update customer_goals set valid_to = $2, ended_by = 'withdrawn' where customer_id = $1 and valid_to is null",
      [customerId, at],
    );
    return (result.rowCount ?? 0) > 0;
  }

  public async history(customerId: string) {
    await this.ready();
    const { rows } = await this.pool.query<Row>(
      `${SELECT} where customer_id = $1 order by version`,
      [customerId],
    );
    return rows.map(toRecord);
  }

  public async deleteCustomer(customerId: string) {
    await this.ready();
    const result = await this.pool.query("delete from customer_goals where customer_id = $1", [
      customerId,
    ]);
    return result.rowCount ?? 0;
  }

  private async transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const result = await run(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }
}
