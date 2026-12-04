import assert from "node:assert/strict";
import test from "node:test";
import {
  baselineEvalCases,
  CRITICAL_EVAL_CASE_IDS,
  JOURNEY_STEP_VALUES,
  EXPECTED_TOOL_USE_VALUES,
  CLIENT_CONTEXT_FIT_VALUES,
} from "./eval-cases.js";

test("baseline eval cases include explicit question-analysis dimensions", () => {
  assert.ok(baselineEvalCases.length > 0);

  for (const evalCase of baselineEvalCases) {
    assert.ok(JOURNEY_STEP_VALUES.includes(evalCase.journeyStep));
    assert.ok(EXPECTED_TOOL_USE_VALUES.includes(evalCase.expectedToolUse));
    assert.ok(CLIENT_CONTEXT_FIT_VALUES.includes(evalCase.clientContextFit));
  }
});

test("critical eval-case inventory references unique baseline ids", () => {
  const baselineIds = new Set(baselineEvalCases.map((evalCase) => evalCase.id));
  const criticalIds = [...CRITICAL_EVAL_CASE_IDS];

  assert.ok(criticalIds.length > 0);
  assert.equal(new Set(criticalIds).size, criticalIds.length);

  for (const caseId of criticalIds) {
    assert.ok(baselineIds.has(caseId), `critical case id missing from baseline cases: ${caseId}`);
  }
});
