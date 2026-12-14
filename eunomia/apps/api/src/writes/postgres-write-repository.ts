/**
 * Writes in Postgres (with EUNOMIA_DATABASE_URL), across several servers:
 * an update applies only if the record still has the status and attempt
 * count it was read with, so two presses on two servers cannot both send.
 * Erased with the customer (privacy/erase-customer.ts).
 */
import type { Pool } from "pg";
import type { WriteRecord, WriteRepository } from "./store.js";
import { runMigration } from "../shared/postgres-migrate.js";

export const PLATFORM_WRITES_SCHEMA = `
create table if not exists platform_writes (
  write_id text primary key,
  customer_id text not null,
  status text not null,
  attempts integer not null,
  created_at timestamptz not null,
  record jsonb not null,
  schema_version integer not null default 1
);
create index if not exists platform_writes_customer on platform_writes (customer_id);
-- Issue #47: the partner whose conversation showed the card; null: the customer's own
-- web chat. Added once. Rows already there take the partner of the conversation whose
-- turn showed them (trace id -> conversation turn -> partner conversation), where that
-- link exists; any other row stays null, so no partner can reach it.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = current_schema() and table_name = 'platform_writes'
      and column_name = 'partner_id'
  ) then
    alter table platform_writes add column partner_id text;
    if to_regclass('conversation_turns') is not null
       and to_regclass('public_conversations') is not null then
      -- As the conversation store does: a table from before partners is all 'legacy'.
      alter table public_conversations
        add column if not exists partner_id text not null default 'legacy';
      execute $fill$
        update platform_writes w set partner_id = p.partner_id
        from conversation_turns t
        join public_conversations p on p.conversation_id::text = t.conversation_id
        where t.trace_id = w.record ->> 'traceId'
      $fill$;
    end if;
  end if;
end
$$;
`;

export class PostgresWriteRepository implements WriteRepository {
  private migrated: Promise<void> | null = null;

  public constructor(private readonly pool: Pool) {}

  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, PLATFORM_WRITES_SCHEMA).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async insert(record: WriteRecord) {
    await this.ready();
    await this.pool.query(
      `insert into platform_writes (write_id, customer_id, partner_id, status, attempts, created_at, record)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [
        record.writeId,
        record.customerId,
        record.partnerId ?? null,
        record.status,
        record.attempts,
        record.createdAt,
        JSON.stringify(record),
      ],
    );
  }

  public async get(writeId: string): Promise<WriteRecord | null> {
    await this.ready();
    const result = await this.pool.query<{ record: WriteRecord; partner_id: string | null }>(
      "select record, partner_id from platform_writes where write_id = $1",
      [writeId],
    );
    const row = result.rows[0];
    if (!row) return null;
    // The column is the owner (the upgrade and move-legacy set it), not the copy in the record.
    const { partnerId: _copy, ...record } = row.record;
    return row.partner_id === null ? record : { ...record, partnerId: row.partner_id };
  }

  public async update(updated: WriteRecord, expected: Pick<WriteRecord, "status" | "attempts">) {
    await this.ready();
    const result = await this.pool.query(
      `update platform_writes set status = $2, attempts = $3, record = $4
       where write_id = $1 and status = $5 and attempts = $6`,
      [
        updated.writeId,
        updated.status,
        updated.attempts,
        JSON.stringify(updated),
        expected.status,
        expected.attempts,
      ],
    );
    return (result.rowCount ?? 0) > 0;
  }
}
