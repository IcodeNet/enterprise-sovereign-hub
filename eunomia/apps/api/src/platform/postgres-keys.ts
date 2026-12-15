import type { Pool } from "pg";
import type { KeyScope, PlatformKey, PlatformKeyStore } from "./keys.js";
import { runMigration } from "../shared/postgres-migrate.js";

export const PLATFORM_KEYS_SCHEMA = `
create table if not exists platform_keys (
  key_id uuid primary key,
  name text not null,
  scope text not null check (scope in ('runtime', 'config')),
  secret_hash text not null unique,
  created_at timestamptz not null,
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz
);
-- Keys made before partners existed all belong to the one 'legacy' partner (see keys.ts).
alter table platform_keys add column if not exists partner_id text not null default 'legacy';
`;

interface KeyRow {
  key_id: string;
  name: string;
  scope: KeyScope;
  partner_id: string;
  secret_hash: string;
  created_at: Date;
  expires_at: Date | null;
  revoked_at: Date | null;
  last_used_at: Date | null;
}

const fromRow = (row: KeyRow): PlatformKey => ({
  keyId: row.key_id,
  name: row.name,
  scope: row.scope,
  partnerId: row.partner_id,
  secretHash: row.secret_hash,
  createdAt: row.created_at.toISOString(),
  expiresAt: row.expires_at?.toISOString() ?? null,
  revokedAt: row.revoked_at?.toISOString() ?? null,
  lastUsedAt: row.last_used_at?.toISOString() ?? null,
});

export class PostgresPlatformKeyStore implements PlatformKeyStore {
  private migrated: Promise<void> | null = null;

  public constructor(private readonly pool: Pool) {}

  /** The table exists before the first read or write; a failed attempt is tried again next time. */
  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, PLATFORM_KEYS_SCHEMA).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async insert(key: PlatformKey): Promise<void> {
    await this.ready();
    await this.pool.query(
      `insert into platform_keys
       (key_id, name, scope, partner_id, secret_hash, created_at, expires_at, revoked_at, last_used_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        key.keyId,
        key.name,
        key.scope,
        key.partnerId,
        key.secretHash,
        key.createdAt,
        key.expiresAt,
        key.revokedAt,
        key.lastUsedAt,
      ],
    );
  }

  public async findByHash(secretHash: string): Promise<PlatformKey | null> {
    await this.ready();
    const result = await this.pool.query<KeyRow>(
      "select * from platform_keys where secret_hash = $1",
      [secretHash],
    );
    return result.rows[0] ? fromRow(result.rows[0]) : null;
  }

  public async find(keyId: string): Promise<PlatformKey | null> {
    await this.ready();
    const result = await this.pool.query<KeyRow>("select * from platform_keys where key_id = $1", [
      keyId,
    ]);
    return result.rows[0] ? fromRow(result.rows[0]) : null;
  }

  public async list(): Promise<PlatformKey[]> {
    await this.ready();
    const result = await this.pool.query<KeyRow>("select * from platform_keys order by created_at");
    return result.rows.map(fromRow);
  }

  public async revoke(keyId: string, at: string): Promise<boolean> {
    await this.ready();
    const result = await this.pool.query(
      "update platform_keys set revoked_at = coalesce(revoked_at, $2) where key_id = $1",
      [keyId, at],
    );
    return result.rowCount === 1;
  }

  public async setExpiry(keyId: string, at: string): Promise<boolean> {
    await this.ready();
    const result = await this.pool.query(
      "update platform_keys set expires_at = $2 where key_id = $1",
      [keyId, at],
    );
    return result.rowCount === 1;
  }

  public async touch(keyId: string, at: string): Promise<void> {
    await this.ready();
    await this.pool.query("update platform_keys set last_used_at = $2 where key_id = $1", [
      keyId,
      at,
    ]);
  }
}
