import type { Pool } from "pg";
import type { CustomerGrant, CustomerGrantStore } from "./customer-grants.js";
import { runMigration } from "../shared/postgres-migrate.js";
import { PUBLIC_CONVERSATIONS_SCHEMA } from "./postgres-conversations.js";

/**
 * One row per (partner, customer) the partner may act for (customer-grants.ts).
 *
 * The first time the table is made, and only then, every partner is allowed
 * every customer it already has a conversation with: "legacy" (everything
 * made before partners existed) and any partner already named (by
 * move-legacy, or keys made with --partner before grants existed). So an
 * upgrade locks no working partner out. Only the first time: a grant revoked
 * later must not come back on the next restart. (`to_regclass` is null while
 * a table does not exist yet; it follows the search path like the rest.) The
 * conversations' own migration runs first, in the same transaction, so their
 * partner column is there to read whichever store a server touches first.
 */
export const PARTNER_CUSTOMERS_SCHEMA = `
do $$
begin
  if to_regclass('partner_customers') is null then
    create table partner_customers (
      partner_id text not null,
      customer_id text not null,
      granted_at timestamptz not null,
      primary key (partner_id, customer_id)
    );
    insert into partner_customers (partner_id, customer_id, granted_at)
    select distinct partner_id, customer_id, now() from public_conversations;
  end if;
end $$;
`;

interface GrantRow {
  partner_id: string;
  customer_id: string;
  granted_at: Date;
}

const fromRow = (row: GrantRow): CustomerGrant => ({
  partnerId: row.partner_id,
  customerId: row.customer_id,
  grantedAt: row.granted_at.toISOString(),
});

export class PostgresCustomerGrantStore implements CustomerGrantStore {
  private migrated: Promise<void> | null = null;

  public constructor(private readonly pool: Pool) {}

  /** The table exists before the first read or write; a failed attempt is tried again next time. */
  public ready(): Promise<void> {
    this.migrated ??= runMigration(
      this.pool,
      PUBLIC_CONVERSATIONS_SCHEMA + PARTNER_CUSTOMERS_SCHEMA,
    ).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async allows(partnerId: string, customerId: string): Promise<boolean> {
    await this.ready();
    const result = await this.pool.query(
      "select 1 from partner_customers where partner_id = $1 and customer_id = $2",
      [partnerId, customerId],
    );
    return result.rowCount === 1;
  }

  public async grant(partnerId: string, customerId: string, at: string): Promise<boolean> {
    await this.ready();
    const result = await this.pool.query(
      `insert into partner_customers (partner_id, customer_id, granted_at) values ($1, $2, $3)
       on conflict (partner_id, customer_id) do nothing`,
      [partnerId, customerId, at],
    );
    return result.rowCount === 1;
  }

  public async revoke(partnerId: string, customerId: string): Promise<boolean> {
    await this.ready();
    const result = await this.pool.query(
      "delete from partner_customers where partner_id = $1 and customer_id = $2",
      [partnerId, customerId],
    );
    return result.rowCount === 1;
  }

  public async list(partnerId: string): Promise<CustomerGrant[]> {
    await this.ready();
    // collate "C": by the bytes of the id, the same order as the memory store,
    // whatever language the database was set up with.
    const result = await this.pool.query<GrantRow>(
      'select * from partner_customers where partner_id = $1 order by customer_id collate "C"',
      [partnerId],
    );
    return result.rows.map(fromRow);
  }

  public async partnersOf(customerId: string): Promise<string[]> {
    await this.ready();
    const result = await this.pool.query<{ partner_id: string }>(
      'select partner_id from partner_customers where customer_id = $1 order by partner_id collate "C"',
      [customerId],
    );
    return result.rows.map((row) => row.partner_id);
  }

  public async partners(): Promise<string[]> {
    await this.ready();
    // group by, not distinct: PostgreSQL refuses `distinct` with an order by a collation
    // the select list does not have; the order is the same byte order as list().
    const result = await this.pool.query<{ partner_id: string }>(
      'select partner_id from partner_customers group by partner_id order by partner_id collate "C"',
    );
    return result.rows.map((row) => row.partner_id);
  }
}
