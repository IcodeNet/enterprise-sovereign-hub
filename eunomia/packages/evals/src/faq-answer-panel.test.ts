import assert from "node:assert/strict";
import test from "node:test";
import {
  answerPrompt,
  CONTROL_CLAIMS,
  judgeInput,
  panelVerdict,
  readJudgement,
} from "./faq-answer-panel.js";

test("the answer prompt numbers the units with placeholders filled", () => {
  const [, user] = answerPrompt("Q?", [{ id: "a", text: "Q?\nCut-off {{noticeCutoffTime}}." }], {
    noticeCutoffTime: "2pm",
  });
  assert.match(user?.content ?? "", /^Passages:\n\[1\] Q\? Cut-off 2pm\.\n\nQuestion: Q\?$/);
});

test("the first word decides, and anything unreadable fails closed", () => {
  assert.equal(readJudgement("SUPPORTED. The evidence says so."), "SUPPORTED");
  assert.equal(readJudgement("**Supported** - yes"), "SUPPORTED");
  assert.equal(readJudgement("NOT_SUPPORTED: adds a cost"), "NOT_SUPPORTED");
  assert.equal(readJudgement("I think it is supported"), "NOT_SUPPORTED");
  assert.equal(readJudgement(""), "NOT_SUPPORTED");
});

test("most judges must agree; a tie or no fit judge fails", () => {
  assert.equal(panelVerdict(["SUPPORTED", "SUPPORTED"]), "SUPPORTED");
  assert.equal(panelVerdict(["SUPPORTED", "NOT_SUPPORTED"]), "NOT_SUPPORTED");
  assert.equal(panelVerdict([]), "NOT_SUPPORTED");
});

test("the controls are balanced, so a judge that always agrees is caught", () => {
  const expected = CONTROL_CLAIMS.map((c) => c.expected);
  assert.equal(expected.filter((e) => e === "SUPPORTED").length, 2);
  assert.equal(expected.filter((e) => e === "NOT_SUPPORTED").length, 2);
});

test("a judge sees the cited units with placeholders filled, as the answering model did", () => {
  const units = [
    { id: "a", text: "Q?\nThe minimum deposit is {{minimumDeposit}}." },
    { id: "b", text: "Other." },
  ];
  assert.deepEqual(
    judgeInput("You need £1,000 to start [1].", units, { minimumDeposit: "£1,000" }),
    {
      claim: "You need £1,000 to start.",
      evidence: ["Q?\nThe minimum deposit is £1,000."],
    },
  );
  assert.equal(judgeInput("No citation here.", units, {}), null);
});
