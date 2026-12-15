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
import type { FastifyReply, FastifyRequest } from "fastify";
import { errorReplyBody, TurnError } from "../errors/catalogue.js";

/**
 * At most this many turns run at once in one API process, unless
 * EUNOMIA_MAX_TURNS_IN_FLIGHT says otherwise. 100 comes from the draft
 * SLOs (doc 20) by Little's law (turns waiting = turns a second × time each
 * waits): a copy must complete at least 200 offline turns a second (doc 20,
 * section 6) with a p95 of at most 500 ms (section 2), and
 * 200 a second × 0.5 s = 100 turns. So at the slowest a copy may be and
 * still meet its throughput target, the last of 100 queued turns is
 * answered within the latency target; one more could only wait longer.
 * On the two-core workspace of doc 21 (about 500 turns a second) 100 turns
 * take about 0.2 s to clear. The load script's usual 50 connections stay
 * under it (each connection has at most one turn in flight), so normal
 * load is never refused. The number follows the SLOs: when the owner
 * approves or changes them, this changes with them.
 */
export const DEFAULT_MAX_TURNS_IN_FLIGHT = 100;

/**
 * The Retry-After of an overload refusal, in seconds: the smallest whole
 * second the header can say. A full process clears its turns in well under
 * a second (100 turns at 200 to 500 a second: 0.2 to 0.5 s), so asking for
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

/** The 503 body and Retry-After for a turn refused because the process is full. */
export function overloadedResponse(reference: string) {
  return {
    headers: { "retry-after": String(OVERLOADED_RETRY_AFTER_SECONDS) },
    body: errorReplyBody(new TurnError("overloaded", "too many turns in flight"), reference),
  };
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

/**
 * A route's onRequest hook that refuses a turn while the process is full,
 * before its body is read, its caller signed in (for the public API, a
 * database read of the key) or the maintenance switch file opened, so a
 * refusal costs as little of the one thread as Fastify allows. The handler
 * still takes its slot with `withTurnSlot`, which is what counts: this early
 * look only saves work when the answer is already "full".
 *
 * Measured (doc 19, section 4, item 8): it did not change what happens when
 * callers send again at once, ignoring Retry-After. The load script's
 * clients do that, and at 200 of them the refusals (about 8,500 a second)
 * still took most of the thread; see doc 19 for the numbers.
 */
export function refuseWhenFull(
  slots: TurnSlots | undefined,
  respond: (reply: FastifyReply) => FastifyReply,
) {
  return async (_request: FastifyRequest, reply: FastifyReply) => {
    if (slots && slots.inFlight >= slots.max) return respond(reply);
  };
}
