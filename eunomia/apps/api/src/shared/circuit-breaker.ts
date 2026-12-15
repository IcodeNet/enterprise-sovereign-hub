/**
 * A circuit breaker per dependency (design review section 3), in the shape
 * the intent classifier already used: after N consecutive failures the
 * breaker opens and calls are skipped until a reset window passes, then the
 * next call may try again. Two extra ways to open it, from provider replies:
 * a 429 opens it for exactly the provider's retry-after, and an exhausted
 * quota opens it until an operator resets it (retrying cannot help).
 *
 * The clock is injected so tests never depend on real time.
 *
 * Two ways to keep them (E11, the resilience work of
 * docs/industrialisation/19-e11-resilience-inventory.md, section 4, item 9):
 *
 * - `SharedBreakers`, used whenever the server keeps its turns' records in
 *   PostgreSQL, so that when one API copy opens a breaker every copy on that
 *   database stops calling the dependency too (see its own comment).
 * - `BreakerRegistry`, for a server with no database and for unit tests: one
 *   set of breakers per process, as before.
 */
import type { Pool } from "pg";
import { runMigration } from "./postgres-migrate.js";

export interface Clock {
  now(): number;
}

export interface BreakerConfig {
  failureThreshold: number;
  resetMs: number;
  clock?: Clock;
}

export interface BreakerState {
  open: boolean;
  consecutiveFailures: number;
  /** Why it is open, when a provider told us (e.g. "rate_limited", "insufficient_quota"). */
  reason: string | null;
}

export class CircuitBreaker {
  private consecutiveFailures = 0;
  /** Open until this time; Infinity means until an operator resets it. */
  private openUntil: number | null = null;
  private reason: string | null = null;
  private readonly clock: Clock;

  public constructor(private readonly config: BreakerConfig) {
    this.clock = config.clock ?? Date;
  }

  public isOpen(): boolean {
    if (this.openUntil === null) return false;
    if (this.clock.now() < this.openUntil) return true;
    // Window passed: half-open, so the next call is allowed to try.
    this.openUntil = null;
    this.consecutiveFailures = 0;
    this.reason = null;
    return false;
  }

  public recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.openUntil = null;
    this.reason = null;
  }

  /** Counts a failure; true when it (re)opened the breaker for `resetMs`. */
  public recordFailure(): boolean {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.config.failureThreshold) {
      this.openUntil = this.clock.now() + this.config.resetMs;
      return true;
    }
    return false;
  }

  /** A 429 with retry-after: stop calling for exactly that long. */
  public openFor(ms: number, reason = "rate_limited"): void {
    this.openUntil = this.clock.now() + ms;
    this.reason = reason;
  }

  /** A failure no retry can fix (e.g. quota exhausted): open until an operator resets it. */
  public openUntilReset(reason: string): void {
    this.openUntil = Number.POSITIVE_INFINITY;
    this.reason = reason;
  }

  /** True while it is open until an operator resets it (an exhausted quota). */
  public untilReset(): boolean {
    return this.openUntil === Number.POSITIVE_INFINITY;
  }

  /** Operator action, or a test. */
  public reset(): void {
    this.recordSuccess();
  }

  public state(): BreakerState {
    return {
      open: this.isOpen(),
      consecutiveFailures: this.consecutiveFailures,
      reason: this.reason,
    };
  }
}

/**
 * What a turn needs from a breaker. The in-memory `CircuitBreaker` answers at
 * once; the shared one (`SharedBreakers`) may first read or write the
 * database, so a turn awaits every call.
 */
export interface DependencyBreaker {
  isOpen(): boolean | Promise<boolean>;
  recordSuccess(): void | Promise<void>;
  recordFailure(): unknown;
  openFor(ms: number, reason?: string): void | Promise<void>;
  openUntilReset(reason: string): void | Promise<void>;
}

/** One breaker per dependency name ("compose:gpt-4o", "tool:getAccountDetails"). */
export interface DependencyBreakers {
  get(name: string): DependencyBreaker;
}

/** One breaker per dependency name ("compose:gpt-4o", "tool:getAccountDetails"), created on first use. */
export class BreakerRegistry implements DependencyBreakers {
  private readonly breakers = new Map<string, CircuitBreaker>();

  public constructor(private readonly config: BreakerConfig) {}

  public get(name: string): CircuitBreaker {
    let breaker = this.breakers.get(name);
    if (!breaker) {
      breaker = new CircuitBreaker(this.config);
      this.breakers.set(name, breaker);
    }
    return breaker;
  }
}

/**
 * The open breakers every API copy on the database shares: one row per
 * dependency name while that breaker is open, with when it closes again and
 * why (always a finite time: see QUOTA_BREAKER_SHARED_MS). Created by the store
 * itself in the existing way (`runMigration`). A row whose time has passed is
 * a closed breaker; the next copy to open that breaker writes over it.
 */
export const SHARED_BREAKERS_SCHEMA = `
create table if not exists dependency_breakers (
  breaker_name text primary key,
  open_until timestamptz not null,
  reason text
);
`;

/**
 * How long a copy trusts its last read of the shared open breakers: 1 s.
 * So a breaker another copy opens is obeyed here within about a second, and
 * a copy reads the table at most once a second however many turns it serves,
 * never once per model or tool call.
 */
export const SHARED_BREAKERS_REFRESH_MS = 1_000;

/**
 * How long an exhausted-quota breaker stays open for every copy: 1 hour.
 * On one copy it is open "until an operator resets it", as before. Before
 * the breakers were shared, a restart cleared it; a row with no end would
 * outlive every restart and leave the model off with nobody told. One hour
 * keeps the copies in step (none keeps calling a provider that has said the
 * quota is gone) and then lets each copy try the model again: if the quota is
 * still exhausted, the first call opens it for another hour. An operator can
 * close it sooner by deleting its row (docs/runbooks/model-quota-breaker.md).
 * The value is the default pending an owner decision.
 */
export const QUOTA_BREAKER_SHARED_MS = 60 * 60_000;

/** The reason an exhausted quota gives (`insufficient_quota`, from the provider). */
export const QUOTA_REASON = "insufficient_quota";

/** A quota breaker still open in the shared table, and when it closes (the database's time). */
export interface OpenQuotaBreaker {
  name: string;
  closesAt: string;
}

interface SharedOpen {
  /** Local clock time (`clock.now()`) when it closes. */
  until: number;
  reason: string | null;
}

/**
 * The database's time once the row lock is held, plus `$2` milliseconds. Read
 * with `clock_timestamp()`, not `now()` (the time the statement started,
 * before any wait for the lock), as the shared rate limits do.
 */
const OPEN_UNTIL = "clock_timestamp() + make_interval(secs => $2::double precision / 1000)";

/**
 * Breakers shared by every API copy on one database (doc 19 section 4,
 * item 9). Only the open state is shared; each copy keeps its own count of
 * failures in a row, exactly as before, and its own copy of what it opened:
 *
 * - **Opening is shared.** When a copy opens a breaker (3 failures in a row
 *   by default, a 429's retry-after, an exhausted quota), it writes one row,
 *   `dependency_breakers`, with the time the breaker closes again, on the
 *   database's clock. Every other copy then treats that dependency as down
 *   until that time. When two copies open the same breaker, the later closing
 *   time wins, so one copy never shortens another's wait.
 * - **Reading is cached.** Every copy reads all open rows at most once a
 *   second (`SHARED_BREAKERS_REFRESH_MS`), one small query shared by every
 *   turn in that second, and converts each "closes in N ms" (worked out by the
 *   database) to its own clock, so copies never compare clocks. A breaker
 *   another copy opened is obeyed here within about a second.
 * - **Writes only on a change.** A success writes nothing; nor does a
 *   failure that does not open the breaker. So the hot path costs no
 *   database round trip beyond that one read a second.
 * - **The same timings and half-open behaviour.** The threshold, the 30 s
 *   window, the 429 and quota rules and "after the window the next call may
 *   try" are unchanged; this copy's own breaker is the in-memory one, so it
 *   behaves exactly as before, and the shared rows only add "another copy
 *   found it down". When the shared time passes, each copy may try again.
 * - **A success does not close another copy's breaker.** A call is only made
 *   while the breaker reads closed here, so a success here can only race a
 *   breaker opened elsewhere in the last second; that breaker runs out on its
 *   own time.
 * - **An exhausted quota is bounded.** This copy's own breaker stays open
 *   until reset, as before, but the shared row closes after
 *   QUOTA_BREAKER_SHARED_MS (1 hour), and every copy, this one included,
 *   closes it then. `reset()` deletes its row, or an operator does
 *   (`delete from dependency_breakers where breaker_name = 'compose:<model>'`),
 *   and every copy closes it at its next read. The server lists any still
 *   open at start (`openQuotaBreakers`).
 * - **Database unreachable: this copy's own breakers.** A failed read or
 *   write is logged (`onError`) and never fails the turn: the copy goes on
 *   with its own in-memory breakers and the last shared rows it read (each
 *   still running out on time). The breaker exists to protect against a dead
 *   model or tool, and a database outage does not make them dead; failing
 *   closed would stop every model and tool call on top of the outage. A turn
 *   on an unreachable database already fails with 503 when its trace cannot
 *   be written, so this choice adds no new way to fail.
 */
export class SharedBreakers implements DependencyBreakers {
  private readonly local: BreakerRegistry;
  private readonly breakers = new Map<string, SharedBreaker>();
  private readonly clock: Clock;
  private shared = new Map<string, SharedOpen>();
  /** When the shared rows were last asked for (local clock); null before the first read. */
  private readAt: number | null = null;
  private reading: Promise<void> | null = null;
  /** Whether the last read of the shared rows succeeded. */
  private readOk = false;
  private migrated: Promise<void> | null = null;

  public constructor(
    private readonly pool: Pool,
    private readonly config: BreakerConfig,
    private readonly options: {
      /** A read or write the database refused; the turn goes on. Only logged. */
      onError?: (error: unknown, action: string) => void;
      refreshMs?: number;
      /** How long an exhausted quota opens it for every copy; QUOTA_BREAKER_SHARED_MS unless a test shortens it. */
      quotaSharedMs?: number;
    } = {},
  ) {
    this.clock = config.clock ?? Date;
    this.local = new BreakerRegistry(config);
  }

  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, SHARED_BREAKERS_SCHEMA).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public get(name: string): SharedBreaker {
    let breaker = this.breakers.get(name);
    if (!breaker) {
      breaker = new SharedBreaker(
        name,
        this.local.get(name),
        this,
        this.config.resetMs,
        this.options.quotaSharedMs ?? QUOTA_BREAKER_SHARED_MS,
      );
      this.breakers.set(name, breaker);
    }
    return breaker;
  }

  /** Whether another copy (or this one) has the breaker open in the shared table, as last read. */
  public async sharedOpen(name: string): Promise<boolean> {
    await this.refresh();
    const open = this.shared.get(name);
    if (!open) return false;
    if (this.clock.now() < open.until) return true;
    this.shared.delete(name);
    return false;
  }

  /** Whether the shared rows as last read are the database's answer (not a failed read). */
  public lastReadOk(): boolean {
    return this.readOk;
  }

  /** The reason a shared open breaker gives, as last read. */
  public sharedReason(name: string): string | null {
    return this.shared.get(name)?.reason ?? null;
  }

  /** Reads every open row, at most once per refresh window; concurrent turns share one read. */
  private async refresh(): Promise<void> {
    const refreshMs = this.options.refreshMs ?? SHARED_BREAKERS_REFRESH_MS;
    if (this.readAt !== null && this.clock.now() - this.readAt < refreshMs) return;
    this.reading ??= this.read().finally(() => {
      this.reading = null;
    });
    await this.reading;
  }

  private async read(): Promise<void> {
    // Set first: a failed read is not retried by every turn in the same window.
    this.readAt = this.clock.now();
    try {
      await this.ready();
      const result = await this.pool.query<{
        breaker_name: string;
        reason: string | null;
        closes_in_ms: number;
      }>(
        `select breaker_name, reason,
           (extract(epoch from open_until - clock_timestamp()) * 1000)::double precision
             as closes_in_ms
         from dependency_breakers where open_until > clock_timestamp()`,
      );
      const readAt = this.clock.now();
      const next = new Map<string, SharedOpen>();
      for (const row of result.rows) {
        next.set(row.breaker_name, {
          until: readAt + Number(row.closes_in_ms),
          reason: row.reason,
        });
      }
      this.shared = next;
      this.readOk = true;
    } catch (error: unknown) {
      this.readOk = false;
      // Keep the last rows read: each still runs out on time.
      this.options.onError?.(error, "read");
    }
  }

  /**
   * The exhausted-quota breakers still open in the shared table, with when
   * each closes, for the warning the server logs at start.
   */
  public async openQuotaBreakers(): Promise<OpenQuotaBreaker[]> {
    await this.ready();
    const result = await this.pool.query<{ breaker_name: string; closes_at: Date }>(
      `select breaker_name, open_until as closes_at from dependency_breakers
       where reason = $1 and open_until > clock_timestamp() order by breaker_name`,
      [QUOTA_REASON],
    );
    return result.rows.map((row) => ({
      name: row.breaker_name,
      closesAt: new Date(row.closes_at).toISOString(),
    }));
  }

  /**
   * Opens `name` for every copy until the database's time plus `ms`. The
   * later closing time wins.
   */
  public async open(name: string, ms: number, reason: string | null): Promise<boolean> {
    try {
      await this.ready();
      await this.pool.query(
        `insert into dependency_breakers as b (breaker_name, open_until, reason)
         values ($1, ${OPEN_UNTIL}, $3)
         on conflict (breaker_name) do update
           set open_until = ${OPEN_UNTIL}, reason = $3
           where b.open_until < ${OPEN_UNTIL}`,
        [name, ms, reason],
      );
      return true;
    } catch (error: unknown) {
      this.options.onError?.(error, "open");
      return false;
    }
  }

  /** Closes `name` for every copy (an operator, or a test). */
  public async close(name: string): Promise<void> {
    this.shared.delete(name);
    try {
      await this.ready();
      await this.pool.query("delete from dependency_breakers where breaker_name = $1", [name]);
    } catch (error: unknown) {
      this.options.onError?.(error, "close");
    }
  }
}

/**
 * One dependency's breaker on one copy: this copy's own in-memory breaker
 * (counts, timings and half-open as before) plus the shared open state.
 */
export class SharedBreaker implements DependencyBreaker {
  public constructor(
    private readonly name: string,
    private readonly own: CircuitBreaker,
    private readonly shared: SharedBreakers,
    private readonly resetMs: number,
    private readonly quotaSharedMs: number,
  ) {}

  /** Whether this copy's "until an operator resets it" is in the shared table. */
  private untilResetShared = false;

  public async isOpen(): Promise<boolean> {
    if (this.own.untilReset() && this.untilResetShared) {
      /*
       * Open until an operator resets it, and written to the shared table:
       * once a read confirms the row is gone (run out after
       * QUOTA_BREAKER_SHARED_MS, or deleted by an operator on any copy), it
       * closes here too, so every copy tries the model again together.
       */
      const open = await this.shared.sharedOpen(this.name);
      if (open || !this.shared.lastReadOk()) return true;
      this.own.reset();
      this.untilResetShared = false;
      return false;
    }
    if (this.own.isOpen()) return true;
    return this.shared.sharedOpen(this.name);
  }

  public recordSuccess(): void {
    this.own.recordSuccess();
  }

  public async recordFailure(): Promise<void> {
    // Written only when this failure opens the breaker: the one change other copies need.
    if (this.own.recordFailure()) {
      await this.shared.open(this.name, this.resetMs, null);
    }
  }

  public async openFor(ms: number, reason = "rate_limited"): Promise<void> {
    this.own.openFor(ms, reason);
    await this.shared.open(this.name, ms, reason);
  }

  public async openUntilReset(reason: string): Promise<void> {
    this.own.openUntilReset(reason);
    this.untilResetShared = await this.shared.open(this.name, this.quotaSharedMs, reason);
  }

  /** Operator action, or a test: closes it here and for every copy. */
  public async reset(): Promise<void> {
    this.own.reset();
    this.untilResetShared = false;
    await this.shared.close(this.name);
  }

  public async state(): Promise<BreakerState> {
    const open = await this.isOpen();
    const own = this.own.state();
    if (own.open) return own;
    return {
      open,
      consecutiveFailures: own.consecutiveFailures,
      reason: open ? this.shared.sharedReason(this.name) : own.reason,
    };
  }
}
