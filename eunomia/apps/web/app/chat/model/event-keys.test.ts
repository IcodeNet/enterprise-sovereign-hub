import assert from "node:assert/strict";
import test from "node:test";
import { eventKeys } from "./event-keys";
import type { RealtimeEvent } from "./types";

const event = (type: string, timestamp: string, traceId?: string): RealtimeEvent => ({
  type,
  customerId: "customer-001",
  timestamp,
  message: type,
  ...(traceId ? { traceId } : {}),
});

test("an event keeps its key when newer events arrive on top", () => {
  const received = event("turn_received", "2026-11-04T19:00:00.000Z", "t-1");
  const replied = event("assistant_reply", "2026-11-04T19:00:01.000Z", "t-1");
  const before = eventKeys([replied, received]);
  const after = eventKeys([event("connected", "2026-11-04T19:00:02.000Z"), replied, received]);
  assert.deepEqual(after.slice(1), before);
});

test("identical events still get different keys, and those keys do not move either", () => {
  const twin = event("connected", "2026-11-04T19:00:00.000Z");
  const keys = eventKeys([twin, twin]);
  assert.equal(new Set(keys).size, 2);
  assert.deepEqual(
    eventKeys([event("assistant_reply", "2026-11-04T19:00:05.000Z"), twin, twin]).slice(1),
    keys,
  );
});
