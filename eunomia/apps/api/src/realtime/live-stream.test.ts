/**
 * The limits of one live-event stream (E11 item 6, doc 19): the slot count
 * per customer and in all, the maximum age, and dropping a reader that falls
 * behind. Run against a stand-in socket, so a "reader that never reads" can be
 * simulated exactly; the HTTP route is tested in routes/realtime.test.ts.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { RealtimeEvent } from "./event-bus.js";
import {
  LIVE_STREAM_LIMITS,
  LiveStreamSlots,
  runLiveStream,
  type LiveStreamEndReason,
  type LiveStreamLimits,
  type StreamSocket,
} from "./live-stream.js";

/** The longest a test waits for something that should happen sooner, so a failure cannot hang the run. */
const TEST_GIVE_UP_MS = 2_000;

/**
 * A stand-in for the HTTP socket. `drains` decides what happens when its
 * buffer is "full": with false it never drains, like a reader that has stopped
 * reading. Each write adds to `writableLength` until the next drain.
 */
class FakeSocket extends EventEmitter implements StreamSocket {
  public writableLength = 0;
  public ended = false;
  public destroyed = false;
  public readonly written: string[] = [];
  public constructor(
    private readonly options: { full: boolean; drainsAfterMs: number | null } = {
      full: false,
      drainsAfterMs: null,
    },
  ) {
    super();
  }
  public write(chunk: string): boolean {
    this.written.push(chunk);
    if (!this.options.full) return true;
    this.writableLength += chunk.length;
    const after = this.options.drainsAfterMs;
    if (after !== null) {
      setTimeout(() => {
        this.writableLength = 0;
        this.emit("drain");
      }, after);
    }
    return false;
  }
  public end(): void {
    this.ended = true;
  }
  public destroy(): void {
    this.destroyed = true;
  }
}

/** Limits short enough for a test; every field named so a test reads as its own story. */
function testLimits(overrides: Partial<LiveStreamLimits> = {}): LiveStreamLimits {
  return {
    ...LIVE_STREAM_LIMITS,
    maxAgeMs: 60_000,
    keepAliveMs: 60_000,
    drainWaitMs: 50,
    ...overrides,
  };
}

/** A tiny event bus for one test: `publish` reaches the stream's subscriber. */
function testBus() {
  let subscriber: ((event: RealtimeEvent) => void) | null = null;
  return {
    subscribe(fn: (event: RealtimeEvent) => void) {
      subscriber = fn;
      return () => {
        subscriber = null;
      };
    },
    publish(message: string) {
      subscriber?.({
        type: "turn_received",
        customerId: "customer-001",
        timestamp: new Date().toISOString(),
        message,
      });
    },
    get subscribed() {
      return subscriber !== null;
    },
  };
}

/** Starts a stream and resolves with why it ended; fails the test if it has not ended in time. */
function startAndAwaitEnd(socket: FakeSocket, limits: LiveStreamLimits, bus = testBus()) {
  let stream: ReturnType<typeof runLiveStream> | undefined;
  const ended = new Promise<{ reason: LiveStreamEndReason; afterMs: number }>((resolve, reject) => {
    const startedAt = Date.now();
    const giveUp = setTimeout(() => {
      stream?.end("server_stop");
      reject(new Error("the stream did not end by itself"));
    }, TEST_GIVE_UP_MS);
    stream = runLiveStream({
      socket,
      customerId: "customer-001",
      limits,
      subscribe: (fn) => bus.subscribe(fn),
      onEnd: (reason) => {
        clearTimeout(giveUp);
        resolve({ reason, afterMs: Date.now() - startedAt });
      },
    });
  });
  return { ended, bus, stream: () => stream! };
}

test("the default limits are positive whole numbers, and the drain wait is shorter than a ping", () => {
  for (const [name, value] of Object.entries(LIVE_STREAM_LIMITS)) {
    assert.ok(Number.isInteger(value) && value > 0, `${name} must be a positive whole number`);
  }
  assert.ok(LIVE_STREAM_LIMITS.perCustomer <= LIVE_STREAM_LIMITS.total);
  assert.ok(LIVE_STREAM_LIMITS.drainWaitMs < LIVE_STREAM_LIMITS.keepAliveMs);
  assert.ok(LIVE_STREAM_LIMITS.keepAliveMs < LIVE_STREAM_LIMITS.maxAgeMs);
});

test("slots: a customer gets at most perCustomer streams, and everyone together at most total", () => {
  const slots = new LiveStreamSlots({ perCustomer: 2, total: 3 });
  assert.equal(slots.take("a"), "ok");
  assert.equal(slots.take("a"), "ok");
  assert.equal(slots.take("a"), "customer_full");
  assert.equal(slots.take("b"), "ok");
  assert.equal(slots.take("c"), "all_full");
  assert.equal(slots.open(), 3);
  slots.release("a");
  assert.equal(slots.openFor("a"), 1);
  assert.equal(slots.take("c"), "ok");
});

test("slots: releasing a customer with no open stream never makes a count negative", () => {
  const slots = new LiveStreamSlots({ perCustomer: 1, total: 1 });
  slots.release("nobody");
  assert.equal(slots.open(), 0);
  assert.equal(slots.take("a"), "ok");
  assert.equal(slots.take("b"), "all_full");
});

test("a stream is ended once its maximum age is reached", async () => {
  const socket = new FakeSocket();
  const { ended } = startAndAwaitEnd(socket, testLimits({ maxAgeMs: 40 }));
  const { reason, afterMs } = await ended;
  assert.equal(reason, "max_age");
  assert.ok(afterMs >= 30, `ended too early, after ${afterMs} ms`);
  assert.equal(socket.ended, true);
});

test("a reader that never drains is dropped within the drain wait", async () => {
  const socket = new FakeSocket({ full: true, drainsAfterMs: null });
  const drainWaitMs = 50;
  // The first write (the "connected" event) already fills the stand-in's buffer.
  const { ended, bus } = startAndAwaitEnd(socket, testLimits({ drainWaitMs }));
  const { reason, afterMs } = await ended;
  assert.equal(reason, "slow_reader");
  assert.ok(afterMs < drainWaitMs + 500, `dropped too late, after ${afterMs} ms`);
  // Ending politely would wait for the full buffer to be sent, which never
  // happens; the connection must be closed at once, dropping the unsent data.
  assert.equal(socket.destroyed, true, "a slow reader's connection was not closed");
  assert.equal(bus.subscribed, false, "the stream still listens for events after it ended");
});

test("a reader that drains within the wait keeps its stream", async () => {
  const socket = new FakeSocket({ full: true, drainsAfterMs: 5 });
  const { ended, stream } = startAndAwaitEnd(socket, testLimits({ drainWaitMs: 200 }));
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(socket.ended, false, "a reader that caught up was dropped");
  stream().end("client_closed");
  assert.equal((await ended).reason, "client_closed");
});

test("events written while waiting for a drain are dropped once the unsent bytes pass the cap", async () => {
  const socket = new FakeSocket({ full: true, drainsAfterMs: null });
  const { ended, bus } = startAndAwaitEnd(
    socket,
    testLimits({ drainWaitMs: 60_000, maxUnsentBytes: 1_000 }),
  );
  bus.publish("x".repeat(2_000));
  const { reason, afterMs } = await ended;
  assert.equal(reason, "slow_reader");
  assert.ok(afterMs < 1_000, `the byte cap did not end the stream quickly (${afterMs} ms)`);
});

test("end is safe to call twice and reports only the first reason", async () => {
  const socket = new FakeSocket();
  const reasons: LiveStreamEndReason[] = [];
  const stream = runLiveStream({
    socket,
    customerId: "customer-001",
    limits: testLimits(),
    subscribe: () => () => undefined,
    onEnd: (reason) => reasons.push(reason),
  });
  stream.end("client_closed");
  stream.end("server_stop");
  assert.deepEqual(reasons, ["client_closed"]);
});

/** How many timers this process has running. */
function timers(): number {
  return process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length;
}

test("a stream ended while waiting for drain leaves no timer behind", () => {
  const before = timers();
  const socket = new FakeSocket({ full: true, drainsAfterMs: null });
  const stream = runLiveStream({
    socket,
    customerId: "customer-001",
    limits: testLimits({ drainWaitMs: 60_000 }),
    subscribe: () => () => undefined,
    onEnd: () => undefined,
  });
  // The ping, the maximum age and the drain wait are now running.
  assert.equal(timers(), before + 3);
  stream.end("client_closed");
  assert.equal(timers(), before, "a timer was left running after the stream ended");
  assert.equal(socket.ended, true);
  assert.equal(socket.destroyed, false, "a client that closed itself needs no forced close");
});
