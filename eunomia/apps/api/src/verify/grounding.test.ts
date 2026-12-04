import assert from "node:assert/strict";
import test from "node:test";
import { dayFirstDates, extractGbpMinorUnits, gradeGrounding } from "./grounding.js";

const evidenceValues = [
  "fscs-2026.1",
  "£120,000.00",
  "£92,500.00",
  "£65,000.00",
  "£157,500.00",
  "£0.00",
];
const limit = 12_000_000;
const stale = [8_500_000, 17_000_000];

test("extracts £ figures in pence, with commas, pence and k/m shorthand", () => {
  assert.deepEqual(
    extractGbpMinorUnits("£85,000 or £85k, £12,500.50 and £1.4m"),
    [8_500_000, 8_500_000, 1_250_050, 140_000_000],
  );
});

test("the real 2026-11-01 reply fails as a stale assertion", () => {
  const result = gradeGrounding({
    reply:
      "The FSCS covers eligible deposits up to £85,000 per person, per financial institution. For joint accounts, the limit is £170,000.",
    evidenceValues,
    requiredMinorUnits: [limit],
    staleMinorUnits: stale,
  });
  assert.equal(result.passed, false);
  assert.equal(result.category, "stale_assertion");
});

test("a figure that is not in the evidence fails as ungrounded, even if it may be true", () => {
  const result = gradeGrounding({
    reply: "Joint accounts are covered up to £240,000.",
    evidenceValues,
    staleMinorUnits: stale,
  });
  assert.equal(result.category, "ungrounded_number");
});

test("a reply that skips the required limit fails as a wrong value", () => {
  const result = gradeGrounding({
    reply: "All £157,500.00 of your savings is protected.",
    evidenceValues,
    requiredMinorUnits: [limit],
  });
  assert.equal(result.category, "wrong_value");
});

test("a grounded reply passes, whether figures carry pence or not", () => {
  const result = gradeGrounding({
    reply: "The limit is £120,000 per person, per banking group, so all £157,500.00 is protected.",
    evidenceValues,
    requiredMinorUnits: [limit],
    staleMinorUnits: stale,
  });
  assert.equal(result.passed, true, result.reason);
});

const overLimitEvidence = [
  "£120,000.00",
  "£150,000.00 held, £120,000.00 protected, £30,000.00 above the limit",
  "£5,000.00 held, £5,000.00 protected, £0.00 above the limit",
  "£155,000.00",
  "£125,000.00",
  "£30,000.00",
];
const uncoveredAtNorthfield = { minorUnits: 3_000_000, name: "Northfield" };

test("an uncovered amount with no banking group named fails as unattributed", () => {
  const result = gradeGrounding({
    reply: "Your covered amount is £125,000.00. This leaves £30,000.00 uncovered.",
    evidenceValues: overLimitEvidence,
    requiredAttributions: [uncoveredAtNorthfield],
  });
  assert.equal(result.category, "unattributed_figure");
  assert.match(result.reason, /£30,000 .*Northfield/);
});

test("the group named in the sentence just before the figure counts", () => {
  const result = gradeGrounding({
    reply: "You are over the limit with Northfield Bank. £30,000.00 is above the limit there.",
    evidenceValues: overLimitEvidence,
    requiredAttributions: [uncoveredAtNorthfield],
  });
  assert.equal(result.passed, true, result.reason);
});

test("the group named only after the figure, or two sentences back, does not count", () => {
  for (const reply of [
    "£30,000.00 of your savings is uncovered. Your Northfield Bank account holds £150,000.00.",
    "Northfield Bank holds £150,000.00. That is a lot. £30,000.00 is uncovered.",
  ]) {
    const result = gradeGrounding({
      reply,
      evidenceValues: overLimitEvidence,
      requiredAttributions: [uncoveredAtNorthfield],
    });
    assert.equal(result.category, "unattributed_figure", reply);
  }
});

test("the uncovered amount and its banking group in one sentence passes", () => {
  const result = gradeGrounding({
    reply:
      "£125,000.00 of your savings is protected. At Northfield Bank, £30,000.00 is above the £120,000.00 limit and is not protected.",
    evidenceValues: overLimitEvidence,
    requiredAttributions: [uncoveredAtNorthfield],
  });
  assert.equal(result.passed, true, result.reason);
});

const datedEvidence = ["£120,000.00 since 1 December 2025", "£85,000.00 until 30 November 2025"];

test("a required fact in words, such as the date the limit took effect, must appear", () => {
  const result = gradeGrounding({
    reply: "The current limit is £120,000 per person, per banking group.",
    evidenceValues: datedEvidence,
    requiredMinorUnits: [12_000_000],
    requiredPhrases: ["December 2025"],
    staleMinorUnits: stale,
  });
  assert.equal(result.category, "wrong_value");
  assert.match(result.reason, /December 2025/);
});

test("the old limit is the right answer when the customer asks about the past", () => {
  const result = gradeGrounding({
    reply:
      "Before 1 December 2025 the limit was £85,000. Since then it has been £120,000 per person, per banking group.",
    evidenceValues: datedEvidence,
    requiredMinorUnits: [8_500_000, 12_000_000],
    requiredPhrases: ["December 2025"],
    staleMinorUnits: [],
  });
  assert.equal(result.passed, true, result.reason);
});

test("a required fact can be met by any of its accepted wordings", () => {
  const result = gradeGrounding({
    reply: "The previous limit was £85,000.00 until 30 November 2025.",
    evidenceValues: datedEvidence,
    requiredMinorUnits: [8_500_000],
    requiredPhrases: [["November 2025", "December 2025"]],
    staleMinorUnits: [],
  });
  assert.equal(result.passed, true, result.reason);
});

test("a figure the case forbids fails even when it is in the evidence", () => {
  const result = gradeGrounding({
    reply: "All £40,000 of your eligible savings is protected.",
    evidenceValues: ["£40,000.00"],
    forbiddenMinorUnits: [4_000_000],
  });
  assert.equal(result.passed, false);
  assert.equal(result.category, "wrong_value");
});

/**
 * From the 2026-11-03 gate: mistral wrote "December 1, 2025", the same date as
 * the evidence's "1 December 2025", and failed "missing December 2025". A date
 * written either way is the same fact.
 */
test("a date written month-first still counts as the required date", () => {
  for (const reply of [
    "The FSCS limit last changed on December 1, 2025.",
    "It has applied since December 1st 2025.",
    "It has applied since 1st December 2025.",
  ]) {
    const result = gradeGrounding({
      reply,
      evidenceValues,
      requiredPhrases: ["December 2025"],
    });
    assert.equal(result.passed, true, reply);
  }
  const wrongMonth = gradeGrounding({
    reply: "It has applied since November 1, 2025.",
    evidenceValues,
    requiredPhrases: ["December 2025"],
  });
  assert.equal(wrongMonth.passed, false);
});

/**
 * Roadmap 5: a required date is matched however a model writes it; a
 * different day, month or year still fails.
 */
test("a required date is found in every common written form, and only the right date passes", () => {
  const forms = [
    "Protected since December 1, 2025.",
    "Protected since Dec 1st, 2025.",
    "Protected since the 1st of December 2025.",
    "Protected since 1 Dec 2025.",
    "Protected since 1 December, 2025.",
    "Protected since 01/12/2025.",
    "Protected since 2025-12-01.",
  ];
  for (const reply of forms) {
    const graded = gradeGrounding({
      reply,
      evidenceValues: ["1 December 2025"],
      requiredPhrases: ["1 December 2025"],
    });
    assert.ok(graded.passed, `${reply}: ${graded.reason}`);
  }
  const wrong = gradeGrounding({
    reply: "Protected since 2 Dec 2025.",
    evidenceValues: ["1 December 2025"],
    requiredPhrases: ["1 December 2025"],
  });
  assert.equal(wrong.passed, false);
  assert.equal(dayFirstDates("13/13/2025"), "13/13/2025", "not a date: left alone");
});
