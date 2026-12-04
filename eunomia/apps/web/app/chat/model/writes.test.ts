import assert from "node:assert/strict";
import test from "node:test";
import { formatPence, partFromInput, writeOutcome } from "./writes";

test("the platform's answer is what the card shows", () => {
  assert.deepEqual(
    writeOutcome(200, { status: "done", message: "Notice given.", canConfirm: false }),
    { status: "done", message: "Notice given.", canConfirm: false },
  );
  assert.deepEqual(
    writeOutcome(200, {
      status: "unconfirmed",
      message: "We could not confirm.",
      canConfirm: true,
    }),
    { status: "unconfirmed", message: "We could not confirm.", canConfirm: true },
  );
});

test("no answer, or a server error, is never done, and pressing again is offered", () => {
  for (const status of [0, 500, 502]) {
    const outcome = writeOutcome(status, null);
    assert.equal(outcome.status, "unconfirmed");
    assert.equal(outcome.canConfirm, true);
    assert.match(outcome.message, /don't know whether this was sent/);
  }
});

test("an expired card, maintenance and a refused press each say what happened", () => {
  assert.equal(writeOutcome(410, {}).status, "expired");
  assert.equal(writeOutcome(410, {}).canConfirm, false);
  assert.match(writeOutcome(503, {}).message, /nothing was sent/);
  assert.equal(writeOutcome(404, {}).canConfirm, false);
  assert.equal(writeOutcome(200, { status: "sending" }).canConfirm, false);
});

test("a typed part is read as pounds and checked against the bank's limits", () => {
  const part = { minMinorUnits: 100000, maxMinorUnits: 6400000 };
  for (const [typed, pence] of [
    ["1500", 150000],
    ["1,500.5", 150050],
    ["£ 1,000.00", 100000],
    ["64000", 6400000],
  ] as const) {
    assert.deepEqual(partFromInput(typed, part), { ok: true, amountMinorUnits: pence }, typed);
  }
  for (const typed of ["", "abc", "1.234", "-500", "1,50", "1e5"]) {
    const read = partFromInput(typed, part);
    assert.equal(read.ok, false, typed);
    assert.match(!read.ok ? read.error : "", /Type an amount in pounds/, typed);
  }
  for (const typed of ["999.99", "64000.01"]) {
    const read = partFromInput(typed, part);
    assert.equal(!read.ok && read.error, "Choose from £1,000.00 to £64,000.00.", typed);
  }
  assert.equal(formatPence(6500000), "£65,000.00");
});

test("an amount the bank does not allow sends nothing, and another may be chosen", () => {
  const outcome = writeOutcome(400, { part: { minMinorUnits: 100000, maxMinorUnits: 6400000 } });
  assert.equal(outcome.status, "not_sent");
  assert.equal(outcome.canConfirm, true);
  assert.match(outcome.message, /Choose from £1,000\.00 to £64,000\.00/);
});
