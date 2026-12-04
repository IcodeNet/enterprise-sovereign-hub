import assert from "node:assert/strict";
import test from "node:test";
import { realtimeEventBus, type RealtimeEvent } from "./event-bus.js";

function nowIso(): string {
  return new Date().toISOString();
}

test("assistant_reply events are redacted before publish", () => {
  const customerId = `customer-redaction-${Date.now()}`;
  const received: RealtimeEvent[] = [];
  const unsubscribe = realtimeEventBus.subscribe(customerId, (event) => {
    received.push(event);
  });

  try {
    realtimeEventBus.publish({
      type: "assistant_reply",
      customerId,
      timestamp: nowIso(),
      traceId: "trace-1",
      message: "my account number is 12345678",
    });
  } finally {
    unsubscribe();
  }

  assert.equal(received.length, 1);
  assert.equal(received[0].type, "assistant_reply");
  assert.equal(received[0].message, "assistant reply generated (content redacted)");
  assert.doesNotMatch(received[0].message, /12345678/);
});

test("non-assistant events keep their message", () => {
  const customerId = `customer-pass-through-${Date.now()}`;
  const received: RealtimeEvent[] = [];
  const unsubscribe = realtimeEventBus.subscribe(customerId, (event) => {
    received.push(event);
  });

  try {
    realtimeEventBus.publish({
      type: "turn_received",
      customerId,
      timestamp: nowIso(),
      traceId: "trace-2",
      message: "chat turn received",
    });
  } finally {
    unsubscribe();
  }

  assert.equal(received.length, 1);
  assert.equal(received[0].type, "turn_received");
  assert.equal(received[0].message, "chat turn received");
});
