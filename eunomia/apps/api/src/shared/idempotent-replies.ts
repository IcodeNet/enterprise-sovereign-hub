/**
 * A chat turn sent twice runs once (owner ask 2026-11-05: retry what can be
 * retried). Before this, a retry after a lost reply or a proxy timeout ran
 * the whole turn again: the conversation got the turn twice, the daily paid
 * turn was reserved twice, a care message opened two handoffs.
 *
 * The client names each turn with an Idempotency-Key header and sends the
 * same key on every retry of that turn (the IETF httpapi
 * "Idempotency-Key" draft). The server keeps the reply it sent for that key
 * and sends it again, without running anything:
 *
 * - a repeat while the first is still running waits for it, for at most
 *   WAIT_BUDGET_MS in all, then gets a 409 "still being answered" with
 *   Retry-After; if the first run ends with "try again" too late for a
 *   whole turn to fit in the web app's limit (RUN_AFTER_WAIT_START_BY_MS),
 *   the repeat gets the same 409 instead of running the turn;
 * - a final reply (2xx, or a 4xx that would come back the same) is kept for
 *   ten minutes and replayed, marked `idempotent-replayed: true`;
 * - a reply that says "try again" (408, 425, 429, 5xx) is not kept, so the
 *   retry really runs;
 * - the same key with a different message is refused (422), never replayed;
 * - a reply larger than MAX_KEPT_REPLY_BYTES is not kept word for word: a
 *   retry gets a 409 saying the request was already handled, so the turn
 *   still never runs twice.
 *
 * Keys are per customer, so one customer's key never replays another's
 * reply. Two stores behind one shape (E11, the resilience work of
 * docs/industrialisation/19-e11-resilience-inventory.md, section 4, item 9):
 *
 * - `PostgresIdempotentReplies`, used whenever the server has a database, so
 *   every API copy on that database shares the kept replies: a retry that
 *   reaches the other copy gets the same reply, and one that arrives while
 *   the first copy is still running the turn waits for it there. Expiry is
 *   set and checked with the database's clock (`now()`), never a copy's own,
 *   so copies whose clocks drift apart still agree on when a key runs out.
 * - `MemoryIdempotentReplies`, for a server with no database and for unit
 *   tests: one store per process, as before.
 */
import { createHash, randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest, onSendHookHandler } from "fastify";
import type { Pool } from "pg";
import { errorReplyBody, TurnError } from "../errors/catalogue.js";
import { TURN_TRACE_WRITTEN_BY_MS } from "../routes/chat-turn.js";
import { isDatabaseUnavailableError } from "./database-unavailable.js";
import { runMigration } from "./postgres-migrate.js";
import { isRetryableStatus } from "./retry.js";

export const IDEMPOTENCY_HEADER = "idempotency-key";
export const REPLAYED_HEADER = "idempotent-replayed";
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
/** How long a final reply is kept for its retries. */
export const DEFAULT_TTL_MS = 10 * 60_000;
const DEFAULT_MAX_ENTRIES = 10_000;
/**
 * The largest reply kept word for word: 64 KiB. A chat reply is a few
 * kilobytes (the answer, a card of a few rows, the trace id), so this only
 * stops something unexpected from filling the store.
 */
export const MAX_KEPT_REPLY_BYTES = 64 * 1024;
/**
 * How long a claim with no reply yet holds its key before another request
 * may take it over: 2 minutes, the same as a public API receipt
 * (RECEIPT_TAKEOVER_MS in routes/public-api.ts). Far longer than a whole
 * turn (23 s at most, TURN_TRACE_WRITTEN_BY_MS), so it only frees a key whose
 * copy stopped mid-turn.
 */
export const CLAIM_TAKEOVER_MS = 2 * 60_000;
/**
 * The web app's own limit for a chat request: 25 s (DEFAULT_UPSTREAM_TIMEOUT_MS
 * in apps/web/app/api/chat/route.ts). After that it stops waiting and shows
 * the customer an error, so an answer sent later is never read.
 */
export const WEB_CHAT_LIMIT_MS = 25_000;
/**
 * The longest a retry waits, in all, for a run of the same key that is still
 * going (in this process or on another API copy): 20 s. That is inside the
 * web app's 25 s limit (WEB_CHAT_LIMIT_MS), with 5 s left for the request to
 * get here and the 409 to get back, so the client reads the 409 and its
 * Retry-After instead of giving up on its own.
 */
export const WAIT_BUDGET_MS = 20_000;
/**
 * The latest a retry that waited may still run the turn itself, counted from
 * when its request arrived: 2 s, the web app's 25 s limit (WEB_CHAT_LIMIT_MS)
 * less the longest turn (23 s, TURN_TRACE_WRITTEN_BY_MS). A retry waits when
 * the first run is still going; if that run then ends with "try again" (a 503,
 * say), the key is freed and the retry could run the turn. Started later than
 * this, the turn could still be running when the web app gives up, so the
 * retry frees the key again without running anything and answers 409 "still
 * being answered" with Retry-After: the client's next retry runs it at once.
 */
export const RUN_AFTER_WAIT_START_BY_MS = WEB_CHAT_LIMIT_MS - TURN_TRACE_WRITTEN_BY_MS;
/** Seconds a client is asked to wait before retrying a request whose first run is still going. */
export const BUSY_RETRY_AFTER_SECONDS = 1;
/** Seconds a client is asked to wait when the store cannot answer (as a turn whose trace could not be written). */
export const STORE_UNAVAILABLE_RETRY_AFTER_SECONDS = 5;
/** Headers a replay sends again; everything else is the server's per-response detail. */
const REPLAYED_HEADERS = ["content-type", "x-trace-id"] as const;

export { isRetryableStatus };

export interface StoredReply {
  status: number;
  headers: Record<string, string>;
  payload: string;
}

/** One request's hold on a key; finishing or freeing it touches only this hold. */
export interface Claim {
  customerId: string;
  key: string;
  token: string;
}

export type Begin =
  | { kind: "run"; claim: Claim }
  | { kind: "replay"; reply: StoredReply }
  | { kind: "wait"; settled: Promise<void> }
  | { kind: "conflict" };

export interface IdempotentReplyStore {
  /**
   * Claims the key for a new run, or says what to do instead. Throws when the
   * store cannot answer: the caller must then not run the turn, because it
   * cannot tell a retry from a new request (503 when the database is
   * unreachable, 500 for any other error). `waitMs` is how much of the
   * caller's wait is left: a "wait" answer's promise settles within it.
   */
  begin(customerId: string, key: string, fingerprint: string, waitMs?: number): Promise<Begin>;
  /** The run finished: keep a final reply, free the key for one that says "try again". */
  finish(claim: Claim, reply: StoredReply): Promise<void>;
  /** The run ended without a reply (the client went away): free the key. */
  abandon(claim: Claim): Promise<void>;
}

/**
 * What is kept for a reply: the reply itself, or, when it is larger than
 * MAX_KEPT_REPLY_BYTES, a short 409 that tells a retry the request was
 * already handled (running it again is what this store exists to prevent).
 */
export function keptReply(reply: StoredReply): StoredReply {
  if (Buffer.byteLength(reply.payload, "utf8") <= MAX_KEPT_REPLY_BYTES) return reply;
  const traceId = reply.headers["x-trace-id"] ?? "";
  return {
    status: 409,
    headers: { "content-type": "application/json; charset=utf-8", "x-trace-id": traceId },
    // No customer wording from the error catalogue: none of its classes says "already done".
    payload: JSON.stringify({
      traceId,
      retryable: false,
      error:
        "This request was already handled, but its reply was too large to keep. Send a new request with a new Idempotency-Key to ask again.",
    }),
  };
}

const noop = () => {};

/** A promise per key that a run in this process holds, so a repeat here waits for it. */
class LocalRuns {
  private readonly runs = new Map<string, { settled: Promise<void>; settle: () => void }>();

  public static id(customerId: string, key: string): string {
    return JSON.stringify([customerId, key]);
  }

  public start(id: string): void {
    let settle: () => void = noop;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.runs.set(id, { settled, settle });
  }

  public settled(id: string): Promise<void> | undefined {
    return this.runs.get(id)?.settled;
  }

  public settle(id: string): void {
    this.runs.get(id)?.settle();
    this.runs.delete(id);
  }
}

interface Entry {
  fingerprint: string;
  token: string;
  storedAt: number;
  reply: StoredReply | null;
}

export class MemoryIdempotentReplies implements IdempotentReplyStore {
  private readonly entries = new Map<string, Entry>();
  private readonly runs = new LocalRuns();

  public constructor(
    private readonly options: { ttlMs?: number; maxEntries?: number; now?: () => number } = {},
  ) {}

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  public async begin(customerId: string, key: string, fingerprint: string): Promise<Begin> {
    this.sweep();
    const id = LocalRuns.id(customerId, key);
    const existing = this.entries.get(id);
    if (existing) {
      if (existing.fingerprint !== fingerprint) return { kind: "conflict" };
      return existing.reply
        ? { kind: "replay", reply: existing.reply }
        : { kind: "wait", settled: this.runs.settled(id) ?? Promise.resolve() };
    }
    const token = randomUUID();
    this.entries.set(id, { fingerprint, token, storedAt: this.now(), reply: null });
    this.runs.start(id);
    return { kind: "run", claim: { customerId, key, token } };
  }

  public async finish(claim: Claim, reply: StoredReply): Promise<void> {
    const id = LocalRuns.id(claim.customerId, claim.key);
    const entry = this.entries.get(id);
    if (!entry || entry.reply || entry.token !== claim.token) return;
    if (isRetryableStatus(reply.status)) {
      this.entries.delete(id);
    } else {
      entry.reply = keptReply(reply);
      entry.storedAt = this.now();
    }
    this.runs.settle(id);
  }

  public async abandon(claim: Claim): Promise<void> {
    const id = LocalRuns.id(claim.customerId, claim.key);
    const entry = this.entries.get(id);
    if (!entry || entry.reply || entry.token !== claim.token) return;
    this.entries.delete(id);
    this.runs.settle(id);
  }

  public size(): number {
    return this.entries.size;
  }

  private sweep(): void {
    const ttl = this.options.ttlMs ?? DEFAULT_TTL_MS;
    const cutoff = this.now() - ttl;
    for (const [id, entry] of this.entries) {
      // Only kept replies expire; a run in progress is freed by finish or abandon.
      if (entry.reply && entry.storedAt < cutoff) this.entries.delete(id);
    }
    const max = this.options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    // Map order is insertion order: the oldest kept replies go first.
    for (const [id, entry] of this.entries) {
      if (this.entries.size <= max) break;
      if (entry.reply) this.entries.delete(id);
    }
  }
}

export const IDEMPOTENT_REPLIES_SCHEMA = `
create table if not exists idempotent_replies (
  customer_id text not null,
  idempotency_key text not null,
  fingerprint text not null,
  claim_id uuid not null,
  reply_status integer,
  reply_headers jsonb,
  reply_payload text,
  expires_at timestamptz not null,
  primary key (customer_id, idempotency_key)
);
create index if not exists idempotent_replies_expires_at on idempotent_replies (expires_at);
`;

/** How often one server removes run-out rows (at most). */
export const REPLIES_SWEEP_INTERVAL_MS = 60_000;
/** How often a repeat on another copy looks again at a run still in progress. */
export const REMOTE_POLL_MS = 100;

/**
 * The database's time plus a number of milliseconds (the query parameter
 * `$n`). Every expiry is set and checked with the database's `now()`, as the
 * shared rate limits do, so the copies never compare their own clocks.
 */
const dbNowPlus = (n: number) =>
  `now() + make_interval(secs => ${"$"}${n}::double precision / 1000)`;

interface ReplyRow {
  fingerprint: string;
  claim_id: string;
  reply_status: number | null;
  reply_headers: Record<string, string> | null;
  reply_payload: string | null;
}

export class PostgresIdempotentReplies implements IdempotentReplyStore {
  private migrated: Promise<void> | null = null;
  private lastSweepMs = Number.NEGATIVE_INFINITY;
  private readonly runs = new LocalRuns();

  public constructor(
    private readonly pool: Pool,
    private readonly options: {
      ttlMs?: number;
      /** How long a claim with no reply holds its key; CLAIM_TAKEOVER_MS unless a test shortens it. */
      claimTakeoverMs?: number;
      /** A failed background sweep or remote wait; only logged. */
      onBackgroundError?: (error: unknown) => void;
      pollMs?: number;
    } = {},
  ) {}

  public ready(): Promise<void> {
    this.migrated ??= runMigration(this.pool, IDEMPOTENT_REPLIES_SCHEMA).catch((error: unknown) => {
      this.migrated = null;
      throw error;
    });
    return this.migrated;
  }

  public async begin(
    customerId: string,
    key: string,
    fingerprint: string,
    waitMs = WAIT_BUDGET_MS,
  ): Promise<Begin> {
    await this.ready();
    // A row deleted between the claim and the read (its run said "try again") is claimed again.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const token = randomUUID();
      /*
       * One statement, so two copies claiming the same key at the same moment
       * cannot both win: the primary key lets one insert through, and the
       * other takes the row over only once it has run out (a kept reply past
       * its ten minutes, or a claim left by a copy that stopped mid-turn).
       * Both times are the database's, so a copy whose clock runs fast or
       * slow neither takes a live key over nor replays a run-out one.
       */
      const claimed = await this.pool.query(
        `insert into idempotent_replies
           (customer_id, idempotency_key, fingerprint, claim_id, expires_at)
         values ($1, $2, $3, $4, ${dbNowPlus(5)})
         on conflict (customer_id, idempotency_key) do update set
           fingerprint = excluded.fingerprint, claim_id = excluded.claim_id,
           reply_status = null, reply_headers = null, reply_payload = null,
           expires_at = excluded.expires_at
         where idempotent_replies.expires_at <= now()`,
        [customerId, key, fingerprint, token, this.options.claimTakeoverMs ?? CLAIM_TAKEOVER_MS],
      );
      this.sweep();
      const id = LocalRuns.id(customerId, key);
      if ((claimed.rowCount ?? 0) > 0) {
        this.runs.start(id);
        return { kind: "run", claim: { customerId, key, token } };
      }
      const row = await this.read(customerId, key);
      if (!row) continue;
      if (row.fingerprint !== fingerprint) return { kind: "conflict" };
      if (row.reply_status !== null) {
        return {
          kind: "replay",
          reply: {
            status: row.reply_status,
            headers: row.reply_headers ?? {},
            payload: row.reply_payload ?? "",
          },
        };
      }
      // In progress: in this process, wait for its run; on another copy, look again until it ends.
      return {
        kind: "wait",
        settled: this.runs.settled(id) ?? this.waitForRemote(customerId, key, row.claim_id, waitMs),
      };
    }
    return { kind: "wait", settled: Promise.resolve() };
  }

  public async finish(claim: Claim, reply: StoredReply): Promise<void> {
    const id = LocalRuns.id(claim.customerId, claim.key);
    try {
      await this.ready();
      if (isRetryableStatus(reply.status)) {
        await this.release(claim);
        return;
      }
      const kept = keptReply(reply);
      await this.pool.query(
        `update idempotent_replies
           set reply_status = $4, reply_headers = $5, reply_payload = $6, expires_at = ${dbNowPlus(7)}
         where customer_id = $1 and idempotency_key = $2 and claim_id = $3
           and reply_status is null`,
        [
          claim.customerId,
          claim.key,
          claim.token,
          kept.status,
          JSON.stringify(kept.headers),
          kept.payload,
          this.options.ttlMs ?? DEFAULT_TTL_MS,
        ],
      );
    } finally {
      // Only now: a repeat waiting in this process then reads the kept reply.
      this.runs.settle(id);
    }
  }

  public async abandon(claim: Claim): Promise<void> {
    try {
      await this.ready();
      await this.release(claim);
    } finally {
      this.runs.settle(LocalRuns.id(claim.customerId, claim.key));
    }
  }

  /** Frees the key, only if this claim still holds it and no reply was kept. */
  private async release(claim: Claim): Promise<void> {
    await this.pool.query(
      `delete from idempotent_replies
       where customer_id = $1 and idempotency_key = $2 and claim_id = $3 and reply_status is null`,
      [claim.customerId, claim.key, claim.token],
    );
  }

  private async read(customerId: string, key: string): Promise<ReplyRow | undefined> {
    const result = await this.pool.query<ReplyRow>(
      `select fingerprint, claim_id, reply_status, reply_headers, reply_payload
       from idempotent_replies where customer_id = $1 and idempotency_key = $2`,
      [customerId, key],
    );
    return result.rows[0];
  }

  /**
   * Settles when another copy's run ends (a reply is kept, or the key is
   * freed or taken over), or once `waitMs` (what is left of the caller's
   * WAIT_BUDGET_MS) has passed, so no poll outlives the request. A read that
   * fails ends the wait: the next `begin` then meets the same failure and
   * the request is refused with 503. Only this process's own elapsed time is
   * measured here, so its clock need not agree with any other copy's.
   */
  private async waitForRemote(
    customerId: string,
    key: string,
    claimId: string,
    waitMs: number,
  ): Promise<void> {
    const pollMs = this.options.pollMs ?? REMOTE_POLL_MS;
    const until = Date.now() + waitMs;
    while (Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, until - Date.now())));
      try {
        const row = await this.read(customerId, key);
        if (!row || row.claim_id !== claimId || row.reply_status !== null) return;
      } catch (error: unknown) {
        this.options.onBackgroundError?.(error);
        return;
      }
    }
  }

  /**
   * Removes run-out rows, at most once a minute per server and without
   * holding up the turn. A run-out row left behind is harmless (a claim
   * takes it over), so a failed sweep is only logged. This copy's clock
   * only paces the sweeps; what has run out is the database's call.
   */
  private sweep(): void {
    const nowMs = Date.now();
    if (nowMs - this.lastSweepMs < REPLIES_SWEEP_INTERVAL_MS) return;
    this.lastSweepMs = nowMs;
    this.removeExpired().catch((error: unknown) => this.options.onBackgroundError?.(error));
  }

  /** Deletes every row that has run out by the database's clock; returns how many. */
  public async removeExpired(): Promise<number> {
    await this.ready();
    const removed = await this.pool.query(
      "delete from idempotent_replies where expires_at <= now()",
    );
    return removed.rowCount ?? 0;
  }
}

const fingerprintOf = (body: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(body ?? null))
    .digest("hex");

/** Which key a request claimed, so onSend and onResponse finish the right one. */
const claimed = new WeakMap<FastifyRequest, Claim>();

/** True when `settled` settles within `ms`; false when the time runs out first. */
async function settledWithin(settled: Promise<void>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([settled.then(() => true as const), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Route hooks for an authenticated route: a preHandler that replays, waits
 * or claims the key, an onSend that keeps the reply, and an onResponse that
 * frees a key whose run never sent one. A request with no key runs as before.
 * `waitBudgetMs` (WAIT_BUDGET_MS unless a test shortens it) bounds the whole
 * wait for a run still going, however many times the hook looks again.
 */
export function idempotencyHooks(
  replies: IdempotentReplyStore,
  options: { waitBudgetMs?: number } = {},
) {
  const waitBudgetMs = options.waitBudgetMs ?? WAIT_BUDGET_MS;
  const preHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const raw = request.headers[IDEMPOTENCY_HEADER];
    if (raw === undefined) return;
    const key = Array.isArray(raw) ? raw[0] : raw;
    if (!key || !KEY_PATTERN.test(key)) {
      return reply.status(400).send({
        ...errorReplyBody(new TurnError("input_invalid", "bad idempotency key"), ""),
        error: "Idempotency-Key must be 8 to 128 letters, digits, '-' or '_'",
      });
    }
    const customerId = request.user.customerId;
    const fingerprint = fingerprintOf(request.body);
    /*
     * One budget for every look: before, each of three looks could wait 25 s
     * on another copy (75 s in all), long after the web app had given up at
     * 25 s. Elapsed time is measured on this copy only.
     */
    const deadline = Date.now() + waitBudgetMs;
    // When the request arrived, by Fastify's own clock, as the turn's 23 s are counted.
    const arrivedAt = Date.now() - reply.elapsedTime;
    let waited = false;
    /*
     * A repeat that waited may find the first run's key freed ("try again"):
     * then it runs, but only if a whole turn still fits in the web app's limit.
     */
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let begun: Begin;
      try {
        begun = await replies.begin(
          customerId,
          key,
          fingerprint,
          Math.max(0, deadline - Date.now()),
        );
      } catch (error: unknown) {
        /*
         * Fail closed: when the store cannot answer, the server cannot tell
         * a retry from a new turn, so the turn is not run. An unreachable
         * database (shared/database-unavailable.ts) is a passing outage:
         * nothing has been done yet, so the same 503 and Retry-After as a
         * turn whose trace could not be written invite a safe retry. Any
         * other store error is a fault for an operator: 500.
         */
        const traceId = randomUUID();
        const unavailable = isDatabaseUnavailableError(error);
        request.log.error(
          { traceId, err: error, ...(unavailable ? {} : { alert: true }) },
          unavailable
            ? "idempotent reply store unreachable; not run"
            : "idempotent reply store failed; not run",
        );
        reply.header("x-trace-id", traceId);
        if (!unavailable) {
          return reply.status(500).send({
            ...errorReplyBody(new TurnError("internal", "idempotency store failed"), traceId),
            error: "idempotency store failed",
          });
        }
        return reply
          .status(503)
          .header("retry-after", String(STORE_UNAVAILABLE_RETRY_AFTER_SECONDS))
          .send({
            ...errorReplyBody(new TurnError("internal", "idempotency store unavailable"), traceId),
            error: "idempotency store unavailable",
          });
      }
      if (begun.kind === "run") {
        if (waited && Date.now() - arrivedAt > RUN_AFTER_WAIT_START_BY_MS) {
          // Too late for a whole turn: free the key unrun, so the client's retry runs it.
          await replies
            .abandon(begun.claim)
            .catch((error: unknown) =>
              request.log.error({ err: error }, "idempotency key could not be freed"),
            );
          break;
        }
        claimed.set(request, begun.claim);
        return;
      }
      if (begun.kind === "conflict") {
        return reply.status(422).send({
          ...errorReplyBody(new TurnError("input_invalid", "idempotency key reused"), ""),
          error: "This Idempotency-Key was already used for a different request",
        });
      }
      if (begun.kind === "replay") {
        return reply
          .status(begun.reply.status)
          .headers({ ...begun.reply.headers, [REPLAYED_HEADER]: "true" })
          .send(begun.reply.payload);
      }
      const left = deadline - Date.now();
      waited = true;
      if (left <= 0 || !(await settledWithin(begun.settled, left))) break;
    }
    /*
     * Still claimed by someone else when the budget ran out (or after three
     * looks), or freed too late to run a whole turn: tell the client to try again shortly, as the public API's
     * receipt does for a message "being answered" (routes/public-api.ts).
     */
    return reply
      .status(409)
      .header("retry-after", String(BUSY_RETRY_AFTER_SECONDS))
      .send({
        ...errorReplyBody(new TurnError("internal", "idempotency key busy"), ""),
        error: "This request is still being answered",
      });
  };

  const onSend: onSendHookHandler = async (request, reply, payload) => {
    const claim = claimed.get(request);
    if (claim && typeof payload === "string") {
      const headers: Record<string, string> = {};
      for (const name of REPLAYED_HEADERS) {
        const value = reply.getHeader(name);
        if (typeof value === "string") headers[name] = value;
      }
      claimed.delete(request);
      /*
       * Not awaited, so a slow database cannot hold the reply. If the write
       * fails, the claim stays without a reply: a retry waits, then may take
       * the key over after CLAIM_TAKEOVER_MS and run again.
       */
      replies
        .finish(claim, { status: reply.statusCode, headers, payload })
        .catch((error: unknown) =>
          request.log.error({ err: error }, "idempotent reply could not be kept"),
        );
    }
    return payload;
  };

  const onResponse = async (request: FastifyRequest) => {
    const claim = claimed.get(request);
    if (claim) {
      claimed.delete(request);
      // The turn was not served: free the key so its retry runs. Not awaited, as above.
      replies
        .abandon(claim)
        .catch((error: unknown) =>
          request.log.error({ err: error }, "idempotency key could not be freed"),
        );
    }
  };

  return { preHandler, onSend, onResponse };
}
