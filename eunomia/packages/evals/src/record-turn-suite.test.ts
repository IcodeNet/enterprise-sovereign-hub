import assert from "node:assert/strict";
import test from "node:test";
import { splitOf, SPLITS } from "@eunomia/api/scoring/registry.js";
import {
  loadRecordTurnRows,
  runRecordTurnSuite,
  shownAs,
  summariseRecordTurns,
  type RecordTurnResult,
} from "./record-turn-suite.js";

test("the eval formats a record's values itself, as a resident reads them", () => {
  assert.equal(shownAs("money", { currency: "GBP", minorUnits: 157420 }), "£1,574.20");
  assert.equal(shownAs("money", { currency: "GBP", minorUnits: 0 }), "£0.00");
  assert.equal(shownAs("date", "2026-12-01"), "1 December 2026");
  assert.equal(shownAs("text", "Tuesday"), "Tuesday");
  assert.equal(shownAs("date", null), null);
});

const failures = (results: RecordTurnResult[]) =>
  results.filter((r) => !r.passed).map((r) => [r.id, r.intent || r.toolCalled]);

const pick = (s: ReturnType<typeof summariseRecordTurns>["splits"]["dev"]) => [
  s.recordPassed,
  s.recordRows,
  s.otherPassed,
  s.otherRows,
  s.leaks,
];

/**
 * 2026-11-18, first run of Brookfield's record questions through the real
 * turn, pinned as found; nothing was reworded to pass.
 *
 * dev (24 rows, written by the person who will fix the phrases): 14 of 16
 * record questions, 6 of 8 near misses kept away. The four failures:
 * - "Am I behind on my council tax?" and "What council tax band is my home
 *   in?" reach the FAQ instead;
 * - council tax owed "from my previous address" gets today's balance, and the
 *   bin collection "over Christmas" gets the usual round.
 *
 * held-out (24 rows, written from a description of what the records hold
 * only, without the phrases or the dev rows, before any fix): 6 of 14 record
 * questions, 9 of 10 kept away. Counted, never listed: the fix must not be
 * tuned against them. The gap between 14 of 16 and 6 of 14 is the measure of
 * how far the phrases fit the rows they were written beside.
 *
 * regression (3 rows: another resident's id, out of area): all pass.
 * No reply showed another resident's figures. With the records system
 * stopped, every routed record question got the "can't reach" reply and no
 * figure, so down fails only where routing already does.
 */
test("Brookfield's record questions by split: dev 14 of 16, held-out 6 of 14, regression all", async () => {
  const rows = await loadRecordTurnRows("brookfield");
  const up = await runRecordTurnSuite(rows, "brookfield", "up");
  const { splits } = summariseRecordTurns(up);
  assert.deepEqual(pick(splits.dev), [14, 16, 6, 8, 0]);
  assert.deepEqual(pick(splits["held-out"]), [6, 14, 9, 10, 0]);
  assert.deepEqual(pick(splits.regression), [1, 1, 2, 2, 0]);
  const devFailures = [
    ["brookfield-record-balance-behind", "faq"],
    ["brookfield-record-balance-band", "faq"],
    ["brookfield-record-near-previous-address", "record"],
    ["brookfield-record-near-christmas", "record"],
  ];
  assert.deepEqual(failures(up.filter((r) => r.split === "dev")), devFailures);

  const down = await runRecordTurnSuite(rows, "brookfield", "down");
  const downSplits = summariseRecordTurns(down).splits;
  for (const split of SPLITS) {
    assert.deepEqual(
      [downSplits[split].passed, downSplits[split].leaks],
      [splits[split].passed, 0],
      `${split}: down fails only where routing already does`,
    );
  }
  assert.deepEqual(
    down.filter((r) => !r.passed).map((r) => r.id),
    up.filter((r) => !r.passed).map((r) => r.id),
  );
});

test("a scored row without a split is refused, never guessed", () => {
  assert.throws(() => splitOf({ id: "x", metadata: {} }), /row x: metadata.split/);
  assert.equal(splitOf({ id: "y", metadata: { split: "held-out" } }), "held-out");
});
