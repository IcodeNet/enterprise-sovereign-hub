import assert from "node:assert/strict";
import test from "node:test";
import { BreakerRegistry, CircuitBreaker } from "./circuit-breaker.js";

function fakeClock(start = 1_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

test("opens after N consecutive failures and closes again after the reset window", () => {
  const clock = fakeClock();
  const breaker = new CircuitBreaker({ failureThreshold: 2, resetMs: 1_000, clock });
  breaker.recordFailure();
  assert.equal(breaker.isOpen(), false);
  breaker.recordFailure();
  assert.equal(breaker.isOpen(), true);
  clock.advance(999);
  assert.equal(breaker.isOpen(), true);
  clock.advance(1);
  assert.equal(breaker.isOpen(), false, "half-open after the window: the next call may try");
});

test("a success resets the count", () => {
  const breaker = new CircuitBreaker({ failureThreshold: 2, resetMs: 1_000, clock: fakeClock() });
  breaker.recordFailure();
  breaker.recordSuccess();
  breaker.recordFailure();
  assert.equal(breaker.isOpen(), false);
});

test("a 429 opens it for exactly the provider's retry-after", () => {
  const clock = fakeClock();
  const breaker = new CircuitBreaker({ failureThreshold: 5, resetMs: 1_000, clock });
  breaker.openFor(20_000);
  clock.advance(19_999);
  assert.equal(breaker.isOpen(), true);
  clock.advance(1);
  assert.equal(breaker.isOpen(), false);
});

test("an exhausted quota keeps it open until an operator resets it", () => {
  const clock = fakeClock();
  const breaker = new CircuitBreaker({ failureThreshold: 5, resetMs: 1_000, clock });
  breaker.openUntilReset("insufficient_quota");
  clock.advance(10_000_000);
  assert.equal(breaker.isOpen(), true);
  assert.equal(breaker.state().reason, "insufficient_quota");
  breaker.reset();
  assert.equal(breaker.isOpen(), false);
});

test("one breaker per dependency: one provider tripping leaves the others alone", () => {
  const registry = new BreakerRegistry({ failureThreshold: 1, resetMs: 1_000, clock: fakeClock() });
  registry.get("compose:gpt-4o").recordFailure();
  assert.equal(registry.get("compose:gpt-4o").isOpen(), true);
  assert.equal(registry.get("compose:gpt-4o-mini").isOpen(), false);
});
