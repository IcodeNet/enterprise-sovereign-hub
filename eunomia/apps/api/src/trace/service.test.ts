/**
 * E11, doc 19 section 4, item 15: a caller can bound its wait for a trace
 * write, and giving up never leaves the one-at-a-time write queue stuck,
 * out of order or with a half-written trace.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { TraceService, TraceWriteWaitExceededError } from "./service.js";
import type { TraceRecord, TraceRepository } from "./store.js";

/** A short wait limit for these tests; the turn's real one is TURN_TRACE_WAIT_LIMIT_MS. */
const TEST_WAIT_LIMIT_MS = 50;
/** How late past the limit a give-up may come on a busy test machine. */
const TIMER_SLACK_MS = 500;
/** Past this the test fails instead of hanging, which is what a wait with no limit does. */
const TEST_TIMEOUT_MS = 5_000;

/**
 * An in-memory repository whose `insertOnce` hangs, like a frozen database,
 * for the trace ids listed in `stall`, until `release()` is called.
 */
function stallingRepository(stall: Set<string>) {
  const kept = new Map<string, TraceRecord>();
  const inserts: string[] = [];
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const repository: TraceRepository = {
    async insertOnce(record) {
      inserts.push(record.traceId);
      if (stall.has(record.traceId)) await released;
      const existing = kept.get(record.traceId);
      if (existing) return { record: existing, inserted: false };
      kept.set(record.traceId, record);
      return { record, inserted: true };
    },
    async get(traceId) {
      return kept.get(traceId) ?? null;
    },
    async modelLatencies() {
      return [];
    },
  };
  return { repository, kept, inserts, release };
}

const trace = (traceId: string) => ({ traceId, customerId: "customer-001", intent: "balance" });

test(
  "a write still queued when its limit passes is cancelled, and the queue carries on in order",
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    const { repository, kept, inserts, release } = stallingRepository(new Set(["stuck"]));
    const service = new TraceService(repository);

    const stuck = service.record(trace("stuck"));
    const startedAt = Date.now();
    const error = await service.record(trace("queued"), { waitLimitMs: TEST_WAIT_LIMIT_MS }).then(
      () => null,
      (failure: unknown) => failure,
    );
    const waitedMs = Date.now() - startedAt;

    assert.ok(error instanceof TraceWriteWaitExceededError, "the caller gets the wait-limit error");
    assert.equal(error.traceId, "queued");
    assert.equal(error.started, false, "it never reached the front of the queue");
    assert.ok(waitedMs >= TEST_WAIT_LIMIT_MS - 1, `gave up after ${waitedMs} ms, not before`);
    assert.ok(waitedMs < TEST_WAIT_LIMIT_MS + TIMER_SLACK_MS, `gave up after ${waitedMs} ms`);

    release();
    await stuck;
    const next = await service.record(trace("next"), { waitLimitMs: TEST_TIMEOUT_MS });

    assert.equal(next.traceId, "next");
    assert.deepEqual(inserts, ["stuck", "next"], "the cancelled write never ran");
    assert.equal(kept.has("queued"), false, "no trace says the unserved turn was served");
    assert.deepEqual([...kept.keys()], ["stuck", "next"]);
  },
);

test(
  "a write already running when its limit passes finishes later, once, and the queue carries on",
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    const { repository, kept, inserts, release } = stallingRepository(new Set(["slow"]));
    const service = new TraceService(repository);

    const error = await service.record(trace("slow"), { waitLimitMs: TEST_WAIT_LIMIT_MS }).then(
      () => null,
      (failure: unknown) => failure,
    );
    assert.ok(error instanceof TraceWriteWaitExceededError);
    assert.equal(error.started, true, "it had begun writing when the caller gave up");

    const behind = service.record(trace("behind"));
    release();
    await behind;

    assert.deepEqual(inserts, ["slow", "behind"], "written once, in submission order");
    assert.deepEqual([...kept.keys()], ["slow", "behind"]);
  },
);

test(
  "a write within its limit returns the trace, as without a limit",
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    const { repository } = stallingRepository(new Set());
    const service = new TraceService(repository);
    const kept = await service.record(trace("quick"), { waitLimitMs: TEST_TIMEOUT_MS });
    assert.equal(kept.traceId, "quick");
    assert.equal(kept.outcome, "reply_served");
  },
);
