/**
 * The overall in-flight limit (E11, doc 19 section 4, item 8): back-pressure
 * for customer turns.
 *
 * **Back-pressure** means a busy service tells callers "not now" instead of
 * taking on more work than it can finish in good time. Without it, every
 * turn that arrives is started at once; past the point where the API's one
 * JavaScript thread is full (doc 21), each extra turn only joins a queue,
 * and every turn in the process waits longer, the ones already accepted
 * included. With it, a turn that would be one too many is refused straight
 * away with 503 and `Retry-After`, so callers learn within milliseconds to
 * try again shortly, and the turns that were accepted keep a bounded wait.
 *
 * A **slot** is one turn running in this process. A route takes a slot
 * before it does any work for the turn and gives it back when its handler
 * ends, however it ends: a reply, an error, the turn deadline, the trace
 * wait's 503 (`TURN_TRACE_WAIT_LIMIT_MS`), or a caller who went away (the
 * turn still runs to its end, so its slot is held until then: it is still
 * work in the process).
 *
 * One count for the whole process, shared by web chat, inbound channels and
 * the public API: they all run the same turn pipeline on the same thread
 * and queue on the same trace and policy audit writes, so the limit is on
 * the process's capacity, not on any one door. Fairness between customers
 * and between partners is the job of the per-customer and per-key rate
 * limits (`shared/rate-limit.ts`); this limit only stops the whole process
 * from being overloaded.
 */
import { randomUUID } from "node:crypto";
import {
  LogController,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import { ERROR_CATALOGUE } from "../errors/catalogue.js";
import { publicErrorFromCatalogue } from "../platform/errors.js";

/**
 * How many turns one process has in flight when its one thread is already
 * fully used: doc 21 measured throughput flattening by about 10 parallel
 * connections, at about 550 turns a second with a median of about 18 ms,
 * and Little's law (turns in flight = turns a second × time each takes)
 * gives 550 × 0.018 s ≈ 10. Past it, more turns in flight only wait longer.
 */
export const MEASURED_KNEE_TURNS_IN_FLIGHT = 10;

/**
 * At most this many turns run at once in one API process, unless
 * EUNOMIA_MAX_TURNS_IN_FLIGHT says otherwise: twice the knee above, so a
 * short burst is absorbed instead of refused, while a turn let in waits at
 * most about 20 turns' worth of the thread (tens of milliseconds, far
 * inside the draft SLO's 500 ms p95). Chosen by measurement (doc 19,
 * section 4, item 8): with callers that wait as Retry-After asks, 10, 20,
 * 50 and 100 were run at 50 and 200 connections; 20 kept throughput and
 * held the served p95 near 70 ms, where 100 let it reach about 200 ms and
 * no limit about 600 ms at 200 connections.
 */
export const DEFAULT_MAX_TURNS_IN_FLIGHT = 2 * MEASURED_KNEE_TURNS_IN_FLIGHT;

/**
 * The Retry-After of an overload refusal, in seconds: the smallest whole
 * second the header can say. A full process clears its turns in well under
 * a second (20 turns at about 500 a second: about 0.04 s), so asking for
 * longer would leave the API idle; the web app waits out a Retry-After of up
 * to 5 s by itself (`MAX_AUTO_WAIT_MS` in apps/web/app/chat/model/turn-retry.ts).
 */
export const OVERLOADED_RETRY_AFTER_SECONDS = 1;

/** EUNOMIA_MAX_TURNS_IN_FLIGHT when it is a whole number of at least 1; else the default. */
export function maxTurnsInFlightFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.EUNOMIA_MAX_TURNS_IN_FLIGHT?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_MAX_TURNS_IN_FLIGHT;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 ? value : DEFAULT_MAX_TURNS_IN_FLIGHT;
}

/** One turn's place in the count; give it back exactly once (a second call does nothing). */
export interface TurnSlot {
  release(): void;
}

export class TurnSlots {
  private running = 0;

  public constructor(public readonly max: number = DEFAULT_MAX_TURNS_IN_FLIGHT) {
    if (!Number.isSafeInteger(max) || max < 1) {
      throw new Error(`the in-flight turn limit must be a whole number of at least 1, not ${max}`);
    }
  }

  /** Whether every slot is taken, so a new turn would be refused. */
  public get full(): boolean {
    return this.running >= this.max;
  }

  /** Turns running in this process now. */
  public get inFlight(): number {
    return this.running;
  }

  /** A slot when fewer than `max` turns are running; null when the process is full. */
  public tryAcquire(): TurnSlot | null {
    if (this.running >= this.max) return null;
    this.running += 1;
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.running -= 1;
      },
    };
  }
}

/**
 * The catalogue body of an overload refusal, built directly from the
 * catalogue entry: its wording has no installation placeholders, so it
 * needs neither a TurnError (whose stack trace costs a little on every
 * refusal) nor the installation's wording lookup. A test keeps it equal to
 * what `errorReplyBody` would give.
 */
function overloadedBody(reference: string) {
  return {
    errorClass: "overloaded" as const,
    reply: ERROR_CATALOGUE.overloaded.customerMessage,
    retryable: true,
    traceId: reference,
  };
}

/** The 503 body and Retry-After for a turn refused because the process is full. */
export function overloadedResponse(reference: string) {
  return {
    headers: { "retry-after": String(OVERLOADED_RETRY_AFTER_SECONDS) },
    body: overloadedBody(reference),
  };
}

/** Which door a request is, if it is a customer turn: chat and inbound share a body shape. */
export type TurnDoor = "chat" | "inbound" | "public";

const TURN_ROUTES: ReadonlyMap<string, TurnDoor> = new Map([
  ["/v1/chat", "chat"],
  ["/v1/inbound/:channel", "inbound"],
  ["/public/v1/conversations/:id/messages", "public"],
]);

/** The door of a customer turn, from the matched route; null for anything else. */
export function turnDoor(request: FastifyRequest): TurnDoor | null {
  if (request.method !== "POST") return null;
  return TURN_ROUTES.get(request.routeOptions.url ?? "") ?? null;
}

/** Sends the overload refusal in the door's own error shape (the public API has its own). */
export function sendOverloaded(reply: FastifyReply, door: TurnDoor) {
  const reference = randomUUID();
  const refused = overloadedResponse(reference);
  reply.status(503).headers(refused.headers);
  if (door === "public") return reply.send(publicErrorFromCatalogue(refused.body));
  if (door === "chat") reply.header("x-trace-id", reference);
  return reply.send(refused.body);
}

/** Requests refused by the gate, so their "request completed" line is not written. */
const refusedRequests = new WeakSet<object>();
/** How often, at most, a summary of refusals is logged. */
const REFUSAL_SUMMARY_EVERY_MS = 1_000;

/**
 * The overload gate: an app-level onRequest hook that refuses a customer
 * turn while the process is full. Register it before any other onRequest
 * hook that does work (server.ts registers it after CORS, which a browser
 * needs to read the 503, and before the maintenance switch's file read).
 * onRequest runs before the body is read and before sign-in, so a refusal
 * parses nothing and checks no key. That order is safe: a caller who is not
 * signed in learns only that the server is busy, and cannot make it busy,
 * because a turn takes its slot in the handler, after sign-in.
 *
 * Each refusal writes no request log line (see `overloadLogController`);
 * instead one warning at most once a second says how many were refused, so
 * an operator still sees overload without a log line per refusal.
 *
 * The handler still takes its slot with `withTurnSlot`: the gate only saves
 * work when the answer is already "full".
 */
export function registerOverloadGate(app: FastifyInstance, slots: TurnSlots): void {
  let refusedSinceSummary = 0;
  let lastSummaryAt = 0;
  app.addHook("onRequest", async (request, reply) => {
    if (!slots.full) return;
    const door = turnDoor(request);
    if (door === null) return;
    refusedRequests.add(request);
    refusedSinceSummary += 1;
    const now = Date.now();
    if (now - lastSummaryAt >= REFUSAL_SUMMARY_EVERY_MS) {
      app.log.warn(
        { refused: refusedSinceSummary, inFlight: slots.inFlight, max: slots.max },
        "turns refused: process full",
      );
      refusedSinceSummary = 0;
      lastSummaryAt = now;
    }
    return sendOverloaded(reply, door);
  });
}

/**
 * Fastify's per-request log lines ("incoming request", "request completed"),
 * left out for a turn the gate refuses: two lines with their redaction cost
 * about an eighth of the thread per refusal in the 200-connection profile.
 * "incoming request" is written before any hook runs, so it is left out for
 * a turn that arrives while the process is full; in the rare case a slot
 * frees before the gate looks, that turn runs without its "incoming request"
 * line, but its "request completed" line (with `responseTime`, which the
 * SLOs are measured from) is always written for a turn that was not refused.
 */
export function overloadLogController(slots: () => TurnSlots | undefined): LogController {
  class OverloadLogController extends LogController {
    public override incomingRequest(request: FastifyRequest, reply: FastifyReply): void {
      if (slots()?.full && turnDoor(request) !== null) return;
      super.incomingRequest(request, reply);
    }

    public override requestCompleted(
      error: Error | null | undefined,
      request: FastifyRequest,
      reply: FastifyReply,
    ): void {
      if (refusedRequests.has(request)) return;
      super.requestCompleted(error, request, reply);
    }
  }
  return new OverloadLogController();
}

/**
 * Runs one turn in a slot: `refuse` answers at once when the process is
 * full, otherwise `run` does the turn and the slot is given back when it
 * ends, whether it returned or threw. Without `slots` (route tests that do
 * not ask for a limit) the turn simply runs.
 */
export async function withTurnSlot<T>(
  slots: TurnSlots | undefined,
  refuse: () => T,
  run: () => Promise<T>,
): Promise<T> {
  if (!slots) return run();
  const slot = slots.tryAcquire();
  if (!slot) return refuse();
  try {
    return await run();
  } finally {
    slot.release();
  }
}
