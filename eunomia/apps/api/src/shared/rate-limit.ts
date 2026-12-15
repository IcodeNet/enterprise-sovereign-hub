/**
 * Rate limits (design review sections 2 and 17): at most N turns per sliding
 * window, per customer (web chat, signed inbound channels and the public API
 * share one count) and per platform key (the public API's sign-in).
 *
 * The algorithm is a sliding window log: every allowed request's time is
 * kept; a request is refused when the window (60 s) already holds N of them,
 * and the refusal's Retry-After is the seconds until the oldest of those
 * leaves the window (at least 1). Refused requests are not counted.
 *
 * Two stores behind one shape (E11, the resilience work of
 * docs/industrialisation/19-e11-resilience-inventory.md, section 4, item 9):
 *
 * - `PostgresRateLimiter`, used whenever the server keeps its records in a
 *   database, so every API copy on that database shares one count: with two
 *   copies, 30 turns a minute stays 30, not 60. Window times come from the
 *   database's clock, never a copy's own.
 * - `CustomerRateLimiter`, for a server with no database and for unit tests:
 *   one count per process, as before.
 *
 * Written here rather than added as a dependency (the brief: ask first).
 */
import type { FastifyBaseLogger } from "fastify";
import type { Pool } from "pg";
import { errorReplyBody, TurnError } from "../errors/catalogue.js";
import { isDatabaseUnavailableError } from "./database-unavailable.js";
import { runMigration } from "./postgres-migrate.js";

export interface RateLimitConfig {
  maxPerWindow: number;
  windowMs: number;
}

export type RateDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/**
 * One count per subject (a customer id or a platform key id). `take` counts
 * a request if it is allowed. It throws when the store cannot answer.
 */
export interface RateLimiter {
  take(subject: string): RateDecision | Promise<RateDecision>;
}

/** The in-memory limiter: one count per process. */
export class CustomerRateLimiter implements RateLimiter {
  private readonly recent = new Map<string, number[]>();

  public constructor(
    private readonly config: RateLimitConfig,
    private readonly clock: { now(): number } = Date,
  ) {}

  public take(customerId: string): RateDecision {
    const now = this.clock.now();
    const windowStart = now - this.config.windowMs;
    const kept = (this.recent.get(customerId) ?? []).filter((at) => at > windowStart);
    if (kept.length >= this.config.maxPerWindow) {
      this.recent.set(customerId, kept);
      const oldest = kept[0] ?? now;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + this.config.windowMs - now) / 1_000)),
      };
    }
    kept.push(now);
    this.recent.set(customerId, kept);
    return { allowed: true };
  }
}

/**
 * What a count is kept for. A separate scope per limiter, so a platform key
 * id can never share a count with a customer id. Only the `customer` rows
 * hold customer ids; privacy/erase-customer.ts erases them with the customer.
 */
export type RateLimitScope = "customer" | "platform_key";

/**
 * Two tables and one function, created by the store itself in the existing
 * way (`runMigration`):
 *
 * - `rate_limit_windows`: one row per subject, with how many of its allowed
 *   requests are still in the window and when the newest of them leaves it
 *   (`expires_at`). The row is the lock that makes each check atomic.
 * - `rate_limit_hits`: one row per allowed request still in its window.
 * - `rate_limit_take(scope, subject, max, window in ms)`: the whole check as
 *   one statement. It locks the subject's row (creating it if new), deletes
 *   that subject's requests that have left the window, then either records
 *   this request or works out Retry-After from the oldest one left. Every
 *   time is the database's clock read once the lock is held
 *   (`clock_timestamp()`), never a copy's own. Not `now()`: that is when the
 *   statement started, before any wait for the lock, so a check that waited
 *   would stamp a time older than turns already counted and let more than
 *   the limit into one window. Two copies checking the same subject at the
 *   same moment queue on the row lock, so together they never allow more
 *   than the limit in any window. Each request is inserted once and deleted once, so a
 *   check costs about the same however high the limit.
 */
export const RATE_LIMIT_SCHEMA = `
create table if not exists rate_limit_windows (
  limit_scope text not null,
  subject_id text not null,
  hits_in_window integer not null,
  expires_at timestamptz not null,
  primary key (limit_scope, subject_id)
);
create index if not exists rate_limit_windows_expires_at on rate_limit_windows (expires_at);
create table if not exists rate_limit_hits (
  limit_scope text not null,
  subject_id text not null,
  hit_at timestamptz not null
);
create index if not exists rate_limit_hits_subject on rate_limit_hits (limit_scope, subject_id, hit_at);
create or replace function rate_limit_take(
  p_scope text, p_subject text, p_max integer, p_window_ms double precision
) returns table (allowed boolean, retry_after_seconds integer)
language plpgsql volatile as $take$
declare
  v_window interval := make_interval(secs => p_window_ms / 1000);
  v_now timestamptz;
  v_count integer;
  v_gone integer;
  v_oldest timestamptz;
begin
  -- Lock the subject's row; a new subject's row is created already locked.
  insert into rate_limit_windows as w (limit_scope, subject_id, hits_in_window, expires_at)
    values (p_scope, p_subject, 0, clock_timestamp())
    on conflict (limit_scope, subject_id) do update set hits_in_window = w.hits_in_window
    returning w.hits_in_window into v_count;
  -- The database's time once the lock is held: not now(), which is when the
  -- statement started, before any wait for the lock. Checks of one subject
  -- then stamp and prune in the order they hold the lock.
  v_now := clock_timestamp();
  -- Requests that have left the window no longer count.
  with gone as (
    delete from rate_limit_hits h
    where h.limit_scope = p_scope and h.subject_id = p_subject and h.hit_at <= v_now - v_window
    returning 1
  )
  select count(*)::integer into v_gone from gone;
  v_count := greatest(v_count - v_gone, 0);
  if v_count < p_max then
    insert into rate_limit_hits (limit_scope, subject_id, hit_at) values (p_scope, p_subject, v_now);
    update rate_limit_windows
      set hits_in_window = v_count + 1, expires_at = v_now + v_window
      where limit_scope = p_scope and subject_id = p_subject;
    return query select true, 0;
    return;
  end if;
  if v_gone > 0 then
    update rate_limit_windows set hits_in_window = v_count
      where limit_scope = p_scope and subject_id = p_subject;
  end if;
  select min(h.hit_at) into v_oldest from rate_limit_hits h
    where h.limit_scope = p_scope and h.subject_id = p_subject;
  return query select false,
    greatest(1, ceil(extract(epoch from (coalesce(v_oldest, v_now) + v_window - v_now))))::integer;
end
$take$;
`;

/** How often one server removes the rows of subjects with nothing left in their window (at most). */
export const RATE_LIMIT_SWEEP_INTERVAL_MS = 60_000;
/** The most idle subjects one sweep removes, so a sweep is always a short statement. */
export const RATE_LIMIT_SWEEP_BATCH = 1_000;

export class PostgresRateLimiter implements RateLimiter {
  private migrated: Promise<void> | null = null;
  private lastSweepMs = Number.NEGATIVE_INFINITY;

  public constructor(
    private readonly pool: Pool,
    private readonly config: RateLimitConfig,
    private readonly scope: RateLimitScope,
    private readonly options: {
      /** A failed background sweep; only logged. */
      onBackgroundError?: (error: unknown) => void;
    } = {},
  ) {}

  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, RATE_LIMIT_SCHEMA).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async take(subject: string): Promise<RateDecision> {
    await this.ready();
    const result = await this.pool.query<{ allowed: boolean; retry_after_seconds: number }>(
      "select allowed, retry_after_seconds from rate_limit_take($1, $2, $3, $4)",
      [this.scope, subject, this.config.maxPerWindow, this.config.windowMs],
    );
    this.sweep();
    const row = result.rows[0];
    if (!row) throw new Error("rate_limit_take returned no row");
    return row.allowed
      ? { allowed: true }
      : { allowed: false, retryAfterSeconds: row.retry_after_seconds };
  }

  /**
   * Removes idle subjects, at most once a minute per server, at most
   * RATE_LIMIT_SWEEP_BATCH of them, and without holding up the request. An
   * idle row left behind is harmless (the next check of that subject clears
   * it), so a failed sweep is only logged. The paced interval uses this
   * server's clock; which rows are idle is decided by the database's.
   */
  private sweep(): void {
    const nowMs = Date.now();
    if (nowMs - this.lastSweepMs < RATE_LIMIT_SWEEP_INTERVAL_MS) return;
    this.lastSweepMs = nowMs;
    this.removeIdle().catch((error: unknown) => this.options.onBackgroundError?.(error));
  }

  /**
   * Deletes up to `limit` subjects (of any scope) whose newest request has
   * left its window, with their requests; returns how many subjects. The
   * time is checked again on the locked row, so a subject that a check has
   * just counted is kept.
   */
  public async removeIdle(limit = RATE_LIMIT_SWEEP_BATCH): Promise<number> {
    await this.ready();
    const removed = await this.pool.query(
      `with idle as (
         delete from rate_limit_windows w
         where (w.limit_scope, w.subject_id) in (
             select limit_scope, subject_id from rate_limit_windows
             where expires_at <= now() limit $1)
           and w.expires_at <= now()
         returning w.limit_scope, w.subject_id
       ), hits as (
         delete from rate_limit_hits h using idle
         where h.limit_scope = idle.limit_scope and h.subject_id = idle.subject_id
       )
       select count(*)::integer as subjects from idle`,
      [limit],
    );
    return (removed.rows[0] as { subjects: number } | undefined)?.subjects ?? 0;
  }
}

export function rateLimitFromEnv(env: NodeJS.ProcessEnv = process.env): RateLimitConfig {
  return {
    maxPerWindow: Number(env.EUNOMIA_RATE_LIMIT_PER_MINUTE) || 30,
    windowMs: 60_000,
  };
}

/** The 429 body and Retry-After for a customer over their limit. */
export function rateLimitedResponse(retryAfterSeconds: number, reference: string) {
  return {
    headers: { "retry-after": String(retryAfterSeconds) },
    body: errorReplyBody(new TurnError("rate_limited", "customer over rate limit"), reference),
  };
}

/** Seconds a client is asked to wait when the limit store cannot answer (as a turn whose trace could not be written). */
export const LIMIT_STORE_UNAVAILABLE_RETRY_AFTER_SECONDS = 5;

export type RateCheck =
  | { kind: "allowed" }
  | { kind: "limited"; status: 429; headers: Record<string, string>; body: LimitBody }
  | { kind: "failed"; status: 503 | 500; headers: Record<string, string>; body: LimitBody };

type LimitBody = ReturnType<typeof errorReplyBody> & { error?: string };

/**
 * Counts one request against `limiter` and says how to answer. Fails closed:
 * when the store cannot answer, the request is not run, as the rest of the
 * turn path does on an unreachable database. An unreachable database
 * (shared/database-unavailable.ts) is a passing outage and nothing has been
 * done yet, so 503 with Retry-After: 5 invites a safe retry; any other store
 * error is a fault for an operator: 500, with an alert in the log.
 */
export async function checkRateLimit(
  limiter: RateLimiter | undefined,
  subject: string,
  traceId: string,
  log: FastifyBaseLogger,
): Promise<RateCheck> {
  if (!limiter) return { kind: "allowed" };
  let decision: RateDecision;
  try {
    decision = await limiter.take(subject);
  } catch (error: unknown) {
    const unavailable = isDatabaseUnavailableError(error);
    log.error(
      { traceId, err: error, ...(unavailable ? {} : { alert: true }) },
      unavailable ? "rate limit store unreachable; not run" : "rate limit store failed; not run",
    );
    if (!unavailable) {
      return {
        kind: "failed",
        status: 500,
        headers: {},
        body: {
          ...errorReplyBody(new TurnError("internal", "rate limit store failed"), traceId),
          error: "rate limit store failed",
        },
      };
    }
    return {
      kind: "failed",
      status: 503,
      headers: { "retry-after": String(LIMIT_STORE_UNAVAILABLE_RETRY_AFTER_SECONDS) },
      body: {
        ...errorReplyBody(new TurnError("internal", "rate limit store unavailable"), traceId),
        error: "rate limit store unavailable",
      },
    };
  }
  if (decision.allowed) return { kind: "allowed" };
  const limited = rateLimitedResponse(decision.retryAfterSeconds, traceId);
  return { kind: "limited", status: 429, headers: limited.headers, body: limited.body };
}
