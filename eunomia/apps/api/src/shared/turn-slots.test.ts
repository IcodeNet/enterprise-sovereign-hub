/**
 * E11, doc 19 section 4, item 8: the in-flight turn count itself. The
 * routes' use of it is tested in routes/turn-slots.test.ts.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { ERROR_CATALOGUE } from "../errors/catalogue.js";
import {
  DEFAULT_MAX_TURNS_IN_FLIGHT,
  maxTurnsInFlightFromEnv,
  OVERLOADED_RETRY_AFTER_SECONDS,
  overloadedResponse,
  TurnSlots,
  withTurnSlot,
} from "./turn-slots.js";

test("the default limit is the draft SLOs' throughput floor times their p95 target", () => {
  // Doc 20: at least 200 offline turns a second per copy (section 6), p95 at most 500 ms (section 2).
  const SLO_TURNS_PER_SECOND = 200;
  const SLO_P95_SECONDS = 0.5;
  assert.equal(DEFAULT_MAX_TURNS_IN_FLIGHT, SLO_TURNS_PER_SECOND * SLO_P95_SECONDS);
});

test("slots are handed out up to the limit, then refused, and each is given back once", () => {
  const slots = new TurnSlots(2);
  const first = slots.tryAcquire();
  const second = slots.tryAcquire();
  assert.ok(first && second);
  assert.equal(slots.inFlight, 2);
  assert.equal(slots.tryAcquire(), null, "a third turn is refused");
  first.release();
  first.release();
  assert.equal(slots.inFlight, 1, "a second release of the same slot does nothing");
  assert.ok(slots.tryAcquire(), "a released slot can be taken again");
});

test("a limit below 1 or not whole is refused at start, not at the first turn", () => {
  for (const bad of [0, -1, 1.5, Number.NaN]) {
    assert.throws(() => new TurnSlots(bad), /whole number of at least 1/);
  }
});

test("EUNOMIA_MAX_TURNS_IN_FLIGHT sets the limit; anything but a whole number of at least 1 keeps the default", () => {
  assert.equal(maxTurnsInFlightFromEnv({}), DEFAULT_MAX_TURNS_IN_FLIGHT);
  assert.equal(maxTurnsInFlightFromEnv({ EUNOMIA_MAX_TURNS_IN_FLIGHT: "40" }), 40);
  assert.equal(maxTurnsInFlightFromEnv({ EUNOMIA_MAX_TURNS_IN_FLIGHT: " 7 " }), 7);
  for (const bad of ["", "0", "-3", "2.5", "lots", "1e3"]) {
    assert.equal(
      maxTurnsInFlightFromEnv({ EUNOMIA_MAX_TURNS_IN_FLIGHT: bad }),
      DEFAULT_MAX_TURNS_IN_FLIGHT,
      bad,
    );
  }
});

test("withTurnSlot gives the slot back whether the turn returns or throws", async () => {
  const slots = new TurnSlots(1);
  assert.equal(
    await withTurnSlot(
      slots,
      () => "refused",
      async () => "served",
    ),
    "served",
  );
  assert.equal(slots.inFlight, 0);
  await assert.rejects(
    withTurnSlot(
      slots,
      () => "refused",
      async () => {
        throw new Error("boom");
      },
    ),
    /boom/,
  );
  assert.equal(slots.inFlight, 0);
  const held = slots.tryAcquire();
  let ran = false;
  const answer = await withTurnSlot(
    slots,
    () => "refused",
    async () => {
      ran = true;
      return "served";
    },
  );
  assert.equal(answer, "refused");
  assert.equal(ran, false, "a refused turn does no work");
  held?.release();
});

test("the refusal is the catalogue's overloaded class: 503, retryable, with Retry-After", () => {
  const { headers, body } = overloadedResponse("ref-1");
  assert.equal(ERROR_CATALOGUE.overloaded.httpStatus, 503);
  assert.equal(ERROR_CATALOGUE.overloaded.alert, false, "a passing blip wakes nobody");
  assert.equal(headers["retry-after"], String(OVERLOADED_RETRY_AFTER_SECONDS));
  assert.equal(body.errorClass, "overloaded");
  assert.equal(body.retryable, true);
  assert.equal(body.traceId, "ref-1");
});
