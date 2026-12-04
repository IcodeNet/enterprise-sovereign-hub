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
 * - a repeat while the first is still running waits for it;
 * - a final reply (2xx, or a 4xx that would come back the same) is kept for
 *   ten minutes and replayed, marked `idempotent-replayed: true`;
 * - a reply that says "try again" (408, 425, 429, 5xx) is not kept, so the
 *   retry really runs;
 * - the same key with a different message is refused (422), never replayed.
 *
 * Keys are per customer, so one customer's key never replays another's
 * reply. Kept in memory, per process: a deployment with several API
 * instances needs a shared store behind the same class (roadmap).
 */
import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest, onSendHookHandler } from "fastify";
import { errorReplyBody, TurnError } from "../errors/catalogue.js";
import { isRetryableStatus } from "./retry.js";

export const IDEMPOTENCY_HEADER = "idempotency-key";
export const REPLAYED_HEADER = "idempotent-replayed";
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const DEFAULT_TTL_MS = 10 * 60_000;
const DEFAULT_MAX_ENTRIES = 10_000;
/** Headers a replay sends again; everything else is the server's per-response detail. */
const REPLAYED_HEADERS = ["content-type", "x-trace-id"] as const;

export { isRetryableStatus };

interface StoredReply {
  status: number;
  headers: Record<string, string>;
  payload: string;
}

interface Entry {
  fingerprint: string;
  storedAt: number;
  reply: StoredReply | null;
  /** Settles when the first request finishes, kept or not. */
  settled: Promise<void>;
  settle: () => void;
}

const noop = () => {};

type Begin =
  | { kind: "run" }
  | { kind: "replay"; reply: StoredReply }
  | { kind: "wait"; settled: Promise<void> }
  | { kind: "conflict" };

export class IdempotentReplies {
  private readonly entries = new Map<string, Entry>();

  public constructor(
    private readonly options: { ttlMs?: number; maxEntries?: number; now?: () => number } = {},
  ) {}

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** Claims the key for a new run, or says what to do instead. */
  public begin(scope: string, fingerprint: string): Begin {
    this.sweep();
    const existing = this.entries.get(scope);
    if (existing) {
      if (existing.fingerprint !== fingerprint) return { kind: "conflict" };
      return existing.reply
        ? { kind: "replay", reply: existing.reply }
        : { kind: "wait", settled: existing.settled };
    }
    let settle = noop;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.entries.set(scope, { fingerprint, storedAt: this.now(), reply: null, settled, settle });
    return { kind: "run" };
  }

  /** The first run finished: keep a final reply, drop one that says "try again". */
  public finish(scope: string, reply: StoredReply): void {
    const entry = this.entries.get(scope);
    if (!entry || entry.reply) return;
    if (isRetryableStatus(reply.status)) {
      this.entries.delete(scope);
    } else {
      entry.reply = reply;
      entry.storedAt = this.now();
    }
    entry.settle();
  }

  /** The first run ended without a reply (the client went away): free the key. */
  public abandon(scope: string): void {
    const entry = this.entries.get(scope);
    if (!entry || entry.reply) return;
    this.entries.delete(scope);
    entry.settle();
  }

  public size(): number {
    return this.entries.size;
  }

  private sweep(): void {
    const ttl = this.options.ttlMs ?? DEFAULT_TTL_MS;
    const cutoff = this.now() - ttl;
    for (const [scope, entry] of this.entries) {
      // Only kept replies expire; a run in progress is freed by finish or abandon.
      if (entry.reply && entry.storedAt < cutoff) this.entries.delete(scope);
    }
    const max = this.options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    // Map order is insertion order: the oldest kept replies go first.
    for (const [scope, entry] of this.entries) {
      if (this.entries.size <= max) break;
      if (entry.reply) this.entries.delete(scope);
    }
  }
}

const fingerprintOf = (body: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(body ?? null))
    .digest("hex");

/** Which key a request claimed, so onSend and onResponse finish the right one. */
const claimed = new WeakMap<FastifyRequest, string>();

/**
 * Route hooks for an authenticated route: a preHandler that replays, waits
 * or claims the key, an onSend that keeps the reply, and an onResponse that
 * frees a key whose run never sent one. A request with no key runs as before.
 */
export function idempotencyHooks(replies: IdempotentReplies) {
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
    const scope = `${request.user.customerId}:${key}`;
    const fingerprint = fingerprintOf(request.body);
    // A repeat that waited may find the first run's key freed ("try again"): then it runs.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const begun = replies.begin(scope, fingerprint);
      if (begun.kind === "run") {
        claimed.set(request, scope);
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
      await begun.settled;
    }
    // Still claimed by someone else after three waits: tell the client to try again.
    return reply
      .status(409)
      .header("retry-after", "1")
      .send({
        ...errorReplyBody(new TurnError("internal", "idempotency key busy"), ""),
        error: "This request is still being handled",
      });
  };

  const onSend: onSendHookHandler = async (request, reply, payload) => {
    const scope = claimed.get(request);
    if (scope && typeof payload === "string") {
      const headers: Record<string, string> = {};
      for (const name of REPLAYED_HEADERS) {
        const value = reply.getHeader(name);
        if (typeof value === "string") headers[name] = value;
      }
      replies.finish(scope, { status: reply.statusCode, headers, payload });
      claimed.delete(request);
    }
    return payload;
  };

  const onResponse = async (request: FastifyRequest) => {
    const scope = claimed.get(request);
    if (scope) {
      replies.abandon(scope);
      claimed.delete(request);
    }
  };

  return { preHandler, onSend, onResponse };
}
