/**
 * The spend counts in Postgres (roadmap 11a; plan "Cloud demo and denial of
 * wallet": counters must be shared, or every new instance starts from
 * zero). Each step is one statement: a paid turn is taken only while the
 * day's count is under the allowance, and the ceiling is crossed exactly
 * once per month, so the owner is told once.
 */
import type { Pool } from "pg";
import type { SpendLedger } from "./spend-guard.js";
import { runMigration } from "../shared/postgres-migrate.js";

export const SPEND_SCHEMA = `
create table if not exists spend_turns (
  day date not null,
  principal_id text not null,
  count integer not null check (count >= 0),
  primary key (day, principal_id)
);
create table if not exists spend_months (
  month text primary key,
  gbp numeric not null default 0,
  notified boolean not null default false
);
`;

export class PostgresSpendLedger implements SpendLedger {
  private migrated: Promise<void> | null = null;

  public constructor(private readonly pool: Pool) {}

  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, SPEND_SCHEMA).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async monthSpendGbp(month: string) {
    await this.ready();
    const result = await this.pool.query<{ gbp: string }>(
      "select gbp from spend_months where month = $1",
      [month],
    );
    return Number(result.rows[0]?.gbp ?? 0);
  }

  public async reserveTurn(day: string, principalId: string, limit: number) {
    await this.ready();
    if (limit <= 0) return false;
    const result = await this.pool.query(
      `insert into spend_turns (day, principal_id, count) values ($1, $2, 1)
       on conflict (day, principal_id) do update set count = spend_turns.count + 1
         where spend_turns.count < $3
       returning count`,
      [day, principalId, limit],
    );
    return (result.rowCount ?? 0) > 0;
  }

  public async addSpend(month: string, gbp: number, ceilingGbp: number) {
    await this.ready();
    const added = await this.pool.query<{ gbp: string }>(
      `insert into spend_months (month, gbp) values ($1, $2)
       on conflict (month) do update set gbp = spend_months.gbp + excluded.gbp
       returning gbp`,
      [month, gbp],
    );
    const spentGbp = Number(added.rows[0]!.gbp);
    if (spentGbp < ceilingGbp) return { spentGbp, crossed: false };
    const marked = await this.pool.query(
      "update spend_months set notified = true where month = $1 and notified = false",
      [month],
    );
    return { spentGbp, crossed: (marked.rowCount ?? 0) > 0 };
  }
}
