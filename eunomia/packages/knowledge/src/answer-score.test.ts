import assert from "node:assert/strict";
import test from "node:test";
import { citationsIn, scoreAnswer, splitSentences } from "./answer-score.js";

const placeholders = { platform: "Tidewell", noticeCutoffTime: "2pm" };
const retrieved = [
  {
    id: "notice",
    text: "How does a notice account work?\nYou give notice in the app, then the money is released when the notice period ends. Notice given after {{noticeCutoffTime}} counts from the next working day.",
  },
  {
    id: "isa",
    text: "Can I hold a cash ISA with {{platform}}?\nYes. You can pay into one cash ISA each tax year.",
  },
];

test("sentences split after the citation, so each claim keeps its own", () => {
  assert.deepEqual(
    splitSentences("You give notice in the app [1]. Notice after 2pm counts tomorrow [1]."),
    ["You give notice in the app [1].", "Notice after 2pm counts tomorrow [1]."],
  );
});

test("a cited answer whose figures are in its units passes, placeholders filled", () => {
  const score = scoreAnswer(
    "Your money is released when the notice period ends [1]. Notice given after 2pm counts from the next working day [1]. You can pay into one cash ISA each tax year [2].",
    retrieved,
    placeholders,
  );
  assert.deepEqual(score, { passed: true, failures: [] });
});

test("an uncited claim, a citation to nothing and a figure from nowhere each fail", () => {
  const score = scoreAnswer(
    "Notice accounts are popular. Notice given after 2pm counts tomorrow [3]. Notice given after 4pm counts from the next working day [1].",
    retrieved,
    placeholders,
  );
  assert.deepEqual(
    score.failures.map((f) => `${f.class}: ${f.detail}`),
    [
      "uncited: no citation",
      "unknown_citation: [3] names no retrieved unit",
      "wrong_evidence: 2pm is not in the cited unit",
      "wrong_evidence: 4pm is not in the cited unit",
    ],
  );
});

test("a figure true in another unit is still wrong evidence when cited to the wrong one", () => {
  const score = scoreAnswer(
    "Notice given after 2pm counts from the next working day [2].",
    retrieved,
    placeholders,
  );
  assert.equal(score.failures[0]?.class, "wrong_evidence");
});

test("several units cited in one bracket count as citations of each", () => {
  const score = scoreAnswer(
    "Notice given after 2pm counts from the next working day [1, 2].",
    retrieved,
    placeholders,
  );
  assert.deepEqual(score, { passed: true, failures: [] });
  assert.deepEqual(citationsIn("A [1, 3]. B [2]"), [1, 3, 2]);
});
