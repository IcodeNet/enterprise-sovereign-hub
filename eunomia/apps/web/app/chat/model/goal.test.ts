import assert from "node:assert/strict";
import test from "node:test";
import {
  checkGoalForm,
  EMPTY_GOAL_FORM,
  formFromGoal,
  goalSummary,
  poundsToMinorUnits,
  type GoalForm,
  type GoalRecord,
} from "./goal";
import { versionLine } from "./customer-record";

const filled: GoalForm = {
  purpose: "house_deposit",
  note: "",
  amount: "£30,000",
  targetDate: "2028-06-30",
  accessNeed: "not_before_target",
  riskProfile: "balanced",
  includeIsa: true,
};

test("amounts are read the way a customer writes them, and nothing is guessed", () => {
  assert.equal(poundsToMinorUnits("£30,000"), 3_000_000);
  assert.equal(poundsToMinorUnits("20000.5"), 2_000_050);
  assert.equal(poundsToMinorUnits(" 750 "), 75_000);
  for (const bad of ["", "0", "-5", "30k", "1.234", "£", "100000001"]) {
    assert.equal(poundsToMinorUnits(bad), null, bad);
  }
});

test("a filled card becomes a stated goal with no trace id", () => {
  const check = checkGoalForm(filled, "2026-11-04");
  assert.deepEqual(check, {
    ok: true,
    input: {
      purpose: "house_deposit",
      targetMinorUnits: 3_000_000,
      targetDate: "2028-06-30",
      accessNeed: "not_before_target",
      riskProfile: "balanced",
      includeIsa: true,
      source: "stated",
    },
  });
});

test("an empty card lists every problem at once, in plain words", () => {
  const check = checkGoalForm(EMPTY_GOAL_FORM, "2026-11-04");
  assert.equal(check.ok, false);
  assert.deepEqual(!check.ok && check.problems, [
    "Choose what you are saving for.",
    "Enter the amount you want to save, in pounds.",
    "Choose the date you want to reach it by.",
    "Choose when you might need the money.",
    "Choose a risk profile.",
  ]);
});

test("today or a past date is refused, and 'something else' needs a description", () => {
  const today = checkGoalForm({ ...filled, targetDate: "2026-11-04" }, "2026-11-04");
  assert.deepEqual(!today.ok && today.problems, [
    "The date you want to reach it by must be in the future.",
  ]);
  const other = checkGoalForm({ ...filled, purpose: "other", note: "  " }, "2026-11-04");
  assert.deepEqual(!other.ok && other.problems, [
    "Tell us in a few words what you are saving for.",
  ]);
});

const saved: GoalRecord = {
  goalId: "g-1",
  version: 2,
  validFrom: "2026-11-04T10:00:00.000Z",
  validTo: null,
  endedBy: null,
  purpose: "house_deposit",
  targetMinorUnits: 3_000_000,
  targetDate: "2028-06-30",
  accessNeed: "not_before_target",
  riskProfile: "balanced",
  includeIsa: true,
  source: "stated",
};

test("the goal strip reads as one plain line, and Change starts from the saved goal", () => {
  assert.equal(goalSummary(saved), "A home deposit: £30,000 by June 2028");
  assert.equal(
    goalSummary({ ...saved, purpose: "other", note: "A wedding" }),
    "A wedding: £30,000 by June 2028",
  );
  assert.deepEqual(formFromGoal(saved), { ...filled, amount: "30000" });
  assert.equal(formFromGoal({ ...saved, targetMinorUnits: 2_000_050 }).amount, "20000.50");
});

test("the customer record names a savings goal version the way it did before the goal hook", () => {
  const ended = { ...saved, validTo: "2026-11-05T10:00:00Z", endedBy: "changed" as const };
  assert.equal(
    versionLine(ended, goalSummary(ended)),
    "v2, 4 Nov 2026, 10:00 to 5 Nov 2026, 10:00, changed: A home deposit: £30,000 by June 2028",
  );
});
