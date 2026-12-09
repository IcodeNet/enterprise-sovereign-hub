/**
 * The policy audit log in Postgres (roadmap 11a), still a hash chain: each
 * entry carries the hash of the one before it, so a removed or changed
 * entry shows. An append takes a lock, reads the last hash and inserts in
 * one transaction, so two servers cannot fork the chain.
 */
import type { Pool } from "pg";
import type { PolicyAuditRecord, PolicyAuditStore, PolicyAuditStoredRecord } from "./contracts.js";
import { computePolicyAuditEntryHash } from "./chain-helpers.js";
import { runMigration } from "../shared/postgres-migrate.js";

export const POLICY_AUDIT_SCHEMA = `
create table if not exists policy_audit (
  seq bigserial primary key,
  trace_id text not null,
  customer_id text not null,
  decision text not null,
  previous_entry_hash text,
  entry_hash text not null unique,
  -- Text, not jsonb: the hash is over the exact JSON, and jsonb reorders keys.
  record text not null,
  recorded_at timestamptz not null
);
`;

/** A lock id for the chain's appends (any fixed number; one chain per database). */
const CHAIN_LOCK = 4_242_006;

export class PostgresPolicyAuditStore implements PolicyAuditStore {
  private migrated: Promise<void> | null = null;

  public constructor(private readonly pool: Pool) {}

  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, POLICY_AUDIT_SCHEMA).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async append(record: PolicyAuditRecord): Promise<PolicyAuditStoredRecord> {
    await this.ready();
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock($1)", [CHAIN_LOCK]);
      const last = await client.query<{ entry_hash: string }>(
        "select entry_hash from policy_audit order by seq desc limit 1",
      );
      const previousEntryHash = last.rows[0]?.entry_hash ?? null;
      const entryHash = computePolicyAuditEntryHash(record, previousEntryHash);
      const stored: PolicyAuditStoredRecord = { ...record, previousEntryHash, entryHash };
      await client.query(
        `insert into policy_audit (trace_id, customer_id, decision, previous_entry_hash, entry_hash, record, recorded_at)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          record.traceId,
          record.customerId,
          record.decision,
          previousEntryHash,
          entryHash,
          JSON.stringify(stored),
          record.timestamp,
        ],
      );
      await client.query("commit");
      return stored;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Walks the chain in order; the first entry whose links or hash do not
   * match, if any. The columns kept beside the record (trace, customer,
   * decision and both hashes) must also match the hashed record text, so a
   * change to a column that queries read, such as decision, is caught too.
   * recorded_at is not compared: no query reads it, and the record keeps its
   * own timestamp under the hash.
   */
  public async verify(): Promise<{ entries: number; brokenAt: number | null }> {
    const { entries, brokenAt } = await this.walk();
    return { entries, brokenAt };
  }

  /** The verify walk, also giving the newest verified hash (the chain's head). */
  private async walk(): Promise<{ entries: number; brokenAt: number | null; head: string | null }> {
    await this.ready();
    const result = await this.pool.query<{
      seq: string;
      trace_id: string;
      customer_id: string;
      decision: string;
      previous_entry_hash: string | null;
      entry_hash: string;
      record: string;
    }>(
      "select seq, trace_id, customer_id, decision, previous_entry_hash, entry_hash, record from policy_audit order by seq",
    );
    let previous: string | null = null;
    for (const row of result.rows) {
      const { previousEntryHash, entryHash, ...record } = JSON.parse(
        row.record,
      ) as PolicyAuditStoredRecord;
      const expected = computePolicyAuditEntryHash(record as PolicyAuditRecord, previous);
      const columnsMatch =
        row.trace_id === record.traceId &&
        row.customer_id === record.customerId &&
        row.decision === record.decision &&
        row.previous_entry_hash === previousEntryHash &&
        row.entry_hash === entryHash;
      if (previousEntryHash !== previous || entryHash !== expected || !columnsMatch) {
        return { entries: result.rows.length, brokenAt: Number(row.seq), head: null };
      }
      previous = entryHash;
    }
    return { entries: result.rows.length, brokenAt: null, head: previous };
  }

  /**
   * The chain's head right now: how many entries and the newest entry's hash,
   * with brokenAt set (and no hash) if the chain does not verify.
   * Kept somewhere anyone who can change the database can't reach (a separate file, a
   * ticket, a signed message), it lets verifyAgainstAnchor catch what verify
   * alone cannot: someone who rewrites every entry and recomputes every hash.
   */
  public async anchor(): Promise<{
    entries: number;
    entryHash: string | null;
    brokenAt: number | null;
  }> {
    // Taken from the same rows the verify walk checked, so an append landing
    // in between can never be anchored unverified.
    const { entries, brokenAt, head } = await this.walk();
    return { entries, entryHash: brokenAt === null ? head : null, brokenAt };
  }

  /**
   * verify(), and the anchored entry is still in its place with the same hash.
   * Entries added after the anchor are fine; a rewrite or a cut is not.
   */
  public async verifyAgainstAnchor(anchor: {
    entries: number;
    entryHash: string | null;
  }): Promise<{ ok: boolean; entries: number; brokenAt: number | null; reason?: string }> {
    const chain = await this.verify();
    if (chain.brokenAt !== null) {
      return { ok: false, ...chain, reason: `the chain breaks at entry ${chain.brokenAt}` };
    }
    if (chain.entries < anchor.entries) {
      return {
        ok: false,
        ...chain,
        reason: `the log has ${chain.entries} entries, fewer than the ${anchor.entries} anchored`,
      };
    }
    if (anchor.entries === 0) return { ok: true, ...chain };
    const result = await this.pool.query<{ entry_hash: string }>(
      "select entry_hash from policy_audit order by seq offset $1 limit 1",
      [anchor.entries - 1],
    );
    if (result.rows[0]?.entry_hash !== anchor.entryHash) {
      return {
        ok: false,
        ...chain,
        reason: `anchored entry ${anchor.entries} has a different hash: the log was rewritten`,
      };
    }
    return { ok: true, ...chain };
  }
}
