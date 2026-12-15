/**
 * The inbound replay check: a signed message from a channel (Telegram, the
 * email gateway) is run once, and the same message sent again within its
 * signature's lifetime is refused (409). Each message is named by its
 * channel, channel id, customer and the channel's own message id.
 *
 * Two stores behind one shape:
 *
 * - `PostgresInboundReplayGuard`, used whenever the server has a database,
 *   so every API copy on that database shares one list (doc 19, section 4,
 *   item 9): a message one copy has run is refused by the other.
 * - `MemoryInboundReplayGuard`, for a server with no database and for unit
 *   tests: one list per process, as before.
 *
 * A message id is kept until its signature would be too old to pass the
 * freshness check anyway (EUNOMIA_INBOUND_MAX_SIGNATURE_AGE_SECONDS, 5
 * minutes by default); after that it is removed. In PostgreSQL that time is
 * set and checked with the database's clock, never a copy's own, so copies
 * whose clocks drift apart still agree on when an id runs out (issue #145).
 */
import type { Pool } from "pg";
import { runMigration } from "../shared/postgres-migrate.js";

export interface InboundReplayGuard {
  /**
   * Claims a message id for `keepMs`. True when this is the first
   * time it is seen (or its earlier claim has run out); false when it is a
   * replay. Throws when the store cannot answer: the caller must then refuse
   * the message, because it cannot tell a replay from a new message.
   * `nowMs` is this copy's time: the in-memory store counts with it; the
   * shared store counts with the database's clock and uses it only to pace
   * its cleanup.
   */
  claim(key: string, nowMs: number, keepMs: number): Promise<boolean>;
  /** Drops a claim, so a retry of a message that was not served is accepted. */
  forget(key: string): Promise<void>;
}

export class MemoryInboundReplayGuard implements InboundReplayGuard {
  private readonly expiries = new Map<string, number>();

  public async claim(key: string, nowMs: number, keepMs: number): Promise<boolean> {
    for (const [seen, expiresAt] of this.expiries) {
      if (expiresAt <= nowMs) this.expiries.delete(seen);
    }
    const existing = this.expiries.get(key);
    if (existing !== undefined && existing > nowMs) return false;
    this.expiries.set(key, nowMs + keepMs);
    return true;
  }

  public async forget(key: string): Promise<void> {
    this.expiries.delete(key);
  }
}

export const INBOUND_REPLAY_SCHEMA = `
create table if not exists inbound_replay_keys (
  replay_key text primary key,
  expires_at timestamptz not null
);
create index if not exists inbound_replay_keys_expires_at on inbound_replay_keys (expires_at);
`;

/** How often one server removes run-out message ids (at most). */
export const REPLAY_SWEEP_INTERVAL_MS = 60_000;

/**
 * The database's time when it is read (clock_timestamp()), plus a number of
 * milliseconds (the query parameter `$n`).
 */
const dbClockPlus = (n: number) =>
  `clock_timestamp() + make_interval(secs => ${"$"}${n}::double precision / 1000)`;

export class PostgresInboundReplayGuard implements InboundReplayGuard {
  private migrated: Promise<void> | null = null;
  private lastSweepMs = Number.NEGATIVE_INFINITY;

  public constructor(
    private readonly pool: Pool,
    private readonly onSweepError: (error: unknown) => void = () => {},
  ) {}

  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, INBOUND_REPLAY_SCHEMA).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async claim(key: string, nowMs: number, keepMs: number): Promise<boolean> {
    await this.ready();
    /*
     * One statement, so two copies claiming the same id at the same moment
     * cannot both win: the primary key lets one insert through, and the other
     * takes the row over only if its claim has already run out. Every time is
     * the database's, read with clock_timestamp() once any row lock is held
     * (not now(), the time the statement started, before a wait for the
     * lock), as the shared rate limits do: a copy whose clock runs slow then
     * cannot let a replay through, nor one that runs fast take a live id over.
     */
    const claimed = await this.pool.query(
      `insert into inbound_replay_keys (replay_key, expires_at)
       values ($1, ${dbClockPlus(2)})
       on conflict (replay_key) do update set expires_at = ${dbClockPlus(2)}
         where inbound_replay_keys.expires_at <= clock_timestamp()`,
      [key, keepMs],
    );
    this.sweep(nowMs);
    return (claimed.rowCount ?? 0) > 0;
  }

  public async forget(key: string): Promise<void> {
    await this.ready();
    await this.pool.query("delete from inbound_replay_keys where replay_key = $1", [key]);
  }

  /**
   * Removes run-out ids, at most once a minute per server and without
   * holding up the message. A run-out id left behind is harmless (claim
   * takes it over), so a failed sweep is only logged. This copy's clock
   * only paces the sweeps; what has run out is the database's call.
   */
  private sweep(nowMs: number): void {
    if (nowMs - this.lastSweepMs < REPLAY_SWEEP_INTERVAL_MS) return;
    this.lastSweepMs = nowMs;
    this.removeExpired().catch(this.onSweepError);
  }

  /** Deletes every id whose claim has run out by the database's clock; returns how many. */
  public async removeExpired(): Promise<number> {
    await this.ready();
    const removed = await this.pool.query(
      "delete from inbound_replay_keys where expires_at <= clock_timestamp()",
    );
    return removed.rowCount ?? 0;
  }
}
