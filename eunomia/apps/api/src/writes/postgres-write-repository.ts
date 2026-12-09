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
      `insert into platform_writes (write_id, customer_id, status, attempts, created_at, record)
       values ($1, $2, $3, $4, $5, $6)`,
      [
        record.writeId,
        record.customerId,
        record.status,
        record.attempts,
        record.createdAt,
        JSON.stringify(record),
      ],
    );
  }

  public async get(writeId: string) {
    await this.ready();
    const result = await this.pool.query<{ record: WriteRecord }>(
      "select record from platform_writes where write_id = $1",
      [writeId],
    );
    return result.rows[0]?.record ?? null;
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
