/**
 * The limits of the live-event stream (GET /v1/realtime/stream; E11 item 6 in
 * docs/industrialisation/19-e11-resilience-inventory.md). The stream is a
 * server-sent event stream: one HTTP answer the server keeps open and keeps
 * writing events into. It exists only while developer tools are on.
 *
 * Without limits, three things could grow without end: the number of open
 * streams, how long one stays open, and the memory held for a reader that has
 * stopped reading. Each limit below is a named number with its reason.
 *
 * Back-pressure and drain, in plain English: every write goes into a buffer in
 * front of the network connection, and the operating system sends the buffer
 * on as fast as the reader takes it. When the buffer is full, `write()` still
 * accepts the data but returns false, meaning "please stop sending for now"
 * (that signal is back-pressure). When the reader has caught up and the buffer
 * has emptied, the connection emits a 'drain' event, meaning "you can send
 * again". A reader that never catches up never drains, and everything written
 * to it stays in this server's memory. So after a write returns false the
 * stream waits for 'drain' for at most `drainWaitMs`, and ends the stream if it
 * does not come (or if the unsent data passes `maxUnsentBytes` first). Such a
 * stream's connection is closed at once, dropping the unsent data: ending it
 * politely would wait for that data to be sent, which may never happen.
 */
import type { RealtimeEvent } from "./event-bus.js";

export interface LiveStreamLimits {
  /** Open streams one signed-in customer may hold at once. */
  perCustomer: number;
  /** Open streams this API process holds at once, for all customers together. */
  total: number;
  /** After this long, in milliseconds, a stream is ended and the client reconnects. */
  maxAgeMs: number;
  /** How often, in milliseconds, a `ping` event is written to keep the connection open. */
  keepAliveMs: number;
  /** How long, in milliseconds, a full buffer may wait for 'drain' before the stream is ended. */
  drainWaitMs: number;
  /** The most unsent data, in bytes, held for one stream while it waits for 'drain'. */
  maxUnsentBytes: number;
  /** Seconds a refused client is told to wait (the Retry-After header) before trying again. */
  refusalRetryAfterSeconds: number;
}

/**
 * Three streams per customer: the developer view opens one per browser tab, so
 * this allows a few tabs while stopping a reconnect loop or a script from
 * taking every slot.
 */
export const MAX_STREAMS_PER_CUSTOMER = 3;

/**
 * Fifty in all: the stream is a developer tool, used by a handful of people at
 * once. Each open stream holds a network connection, a timer and a listener,
 * so the cap keeps that cost small whatever happens.
 */
export const MAX_STREAMS_TOTAL = 50;

/**
 * Ten minutes. A forgotten tab gives its slot back within this time, and the
 * reconnect signs in again, so a token that was withdrawn or has expired
 * stops receiving events within ten minutes rather than never.
 */
export const MAX_STREAM_AGE_MS = 10 * 60 * 1_000;

/** Fifteen seconds, unchanged: well inside the usual idle cut-off of proxies (often 30 to 60 seconds). */
export const KEEP_ALIVE_PING_MS = 15_000;

/**
 * Five seconds. A reader on a working connection empties the buffer in far
 * less; one that has not caught up in five seconds has stopped reading or is
 * on a connection too slow for the developer view. Shorter than one ping, so a
 * stuck stream is found before the next ping adds to its buffer.
 */
export const DRAIN_WAIT_MS = 5_000;

/**
 * One mebibyte (1,048,576 bytes): hundreds of events. A burst of events while
 * waiting for 'drain' cannot hold more than this in memory per stream.
 */
export const MAX_UNSENT_BYTES = 1_024 * 1_024;

/**
 * Five seconds: a slot frees the moment any stream closes, so a short wait is
 * enough. The web app's stream reader also waits longer after each refusal.
 */
export const STREAM_REFUSAL_RETRY_AFTER_SECONDS = 5;

export const LIVE_STREAM_LIMITS: LiveStreamLimits = {
  perCustomer: MAX_STREAMS_PER_CUSTOMER,
  total: MAX_STREAMS_TOTAL,
  maxAgeMs: MAX_STREAM_AGE_MS,
  keepAliveMs: KEEP_ALIVE_PING_MS,
  drainWaitMs: DRAIN_WAIT_MS,
  maxUnsentBytes: MAX_UNSENT_BYTES,
  refusalRetryAfterSeconds: STREAM_REFUSAL_RETRY_AFTER_SECONDS,
};

export type SlotDecision = "ok" | "customer_full" | "all_full";

/** Counts open streams per customer and in all. Every `take` that says "ok" must be paired with one `release`. */
export class LiveStreamSlots {
  private readonly perCustomer = new Map<string, number>();
  private total = 0;

  public constructor(private readonly limits: Pick<LiveStreamLimits, "perCustomer" | "total">) {}

  public take(customerId: string): SlotDecision {
    const mine = this.openFor(customerId);
    if (mine >= this.limits.perCustomer) return "customer_full";
    if (this.total >= this.limits.total) return "all_full";
    this.perCustomer.set(customerId, mine + 1);
    this.total += 1;
    return "ok";
  }

  public release(customerId: string): void {
    const mine = this.openFor(customerId);
    if (mine === 0) return;
    if (mine === 1) this.perCustomer.delete(customerId);
    else this.perCustomer.set(customerId, mine - 1);
    this.total -= 1;
  }

  public openFor(customerId: string): number {
    return this.perCustomer.get(customerId) ?? 0;
  }

  public open(): number {
    return this.total;
  }
}

/** What a stream needs of its connection: the part of Node's writable stream it uses. */
export interface StreamSocket {
  write(chunk: string): boolean;
  end(): void;
  /** Closes the connection at once, dropping anything not yet sent. */
  destroy(): void;
  once(event: "drain", listener: () => void): unknown;
  off(event: "drain", listener: () => void): unknown;
  /** Bytes written but not yet sent on. */
  readonly writableLength: number;
}

/** Why a stream ended; logged, and used by the tests. */
export type LiveStreamEndReason = "client_closed" | "max_age" | "slow_reader" | "server_stop";

function sse(event: RealtimeEvent): string {
  return `event: eunomia\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Runs one stream: writes the "connected" event, every event the customer's
 * subscription delivers, and a ping every `keepAliveMs`, until the client
 * closes, the maximum age passes, the reader falls behind, or the server
 * stops. `onEnd` is called exactly once, whichever comes first; the caller
 * releases the stream's slot there.
 */
export function runLiveStream(options: {
  socket: StreamSocket;
  customerId: string;
  limits: LiveStreamLimits;
  subscribe: (fn: (event: RealtimeEvent) => void) => () => void;
  onEnd: (reason: LiveStreamEndReason) => void;
}): { end(reason: LiveStreamEndReason): void } {
  const { socket, customerId, limits } = options;
  let ended = false;
  let drainTimer: NodeJS.Timeout | undefined;
  let unsubscribe: (() => void) | undefined;

  const onDrain = (): void => {
    clearTimeout(drainTimer);
    drainTimer = undefined;
  };

  const end = (reason: LiveStreamEndReason): void => {
    if (ended) return;
    ended = true;
    clearInterval(keepAlive);
    clearTimeout(maxAge);
    clearTimeout(drainTimer);
    socket.off("drain", onDrain);
    unsubscribe?.();
    // A slow reader's buffer is full, and end() would wait for it to be sent,
    // which may never happen: the connection and its unsent data would stay
    // in memory. So it is closed at once (destroy), dropping the unsent data.
    // Every other end is polite, so the client receives what was written.
    if (reason === "slow_reader") socket.destroy();
    else socket.end();
    options.onEnd(reason);
  };

  const write = (event: RealtimeEvent): void => {
    if (ended) return;
    const accepted = socket.write(sse(event));
    if (socket.writableLength > limits.maxUnsentBytes) {
      end("slow_reader");
      return;
    }
    // Back-pressure: start the wait for 'drain' once; later writes join the same wait.
    if (!accepted && drainTimer === undefined) {
      drainTimer = setTimeout(() => end("slow_reader"), limits.drainWaitMs);
      socket.once("drain", onDrain);
    }
  };

  const keepAlive = setInterval(() => {
    write({ type: "ping", customerId, timestamp: new Date().toISOString(), message: "ping" });
  }, limits.keepAliveMs);
  const maxAge = setTimeout(() => end("max_age"), limits.maxAgeMs);

  write({
    type: "connected",
    customerId,
    timestamp: new Date().toISOString(),
    message: "realtime stream connected",
  });
  if (!ended) unsubscribe = options.subscribe(write);

  return { end };
}
