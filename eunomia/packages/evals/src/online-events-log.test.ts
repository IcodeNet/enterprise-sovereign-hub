import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseOnlineEventsText, readOnlineEvents } from "./online-events-log.js";
import { withTempDir } from "./test-temp-dir.js";

test("parseOnlineEventsText keeps valid events and counts invalid lines", () => {
  const text = [
    '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":true,"passRate":1,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1},"gateFailures":["minPassRate"],"classifierSignals":{"evaluated":7,"primaryAttempted":0,"fallbackUsed":0,"degraded":0,"circuitOpen":0},"reviewerCalibrationSignals":{"comparableDecisions":5,"agreementRate":0.8,"totalDecisions":8,"nonAcceptedDecisions":2,"rubricScoredDecisions":4,"rubricUnscoredRate":0.25,"policyComplianceScored":4,"policyComplianceFailRate":0}}',
    "not-json",
    '{"timestamp":"bad-shape"}',
    '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":true,"passRate":1,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1},"reviewerCalibrationSignals":{"comparableDecisions":"bad"}}',
    '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":true,"passRate":1,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1},"gateFailures":[1]}',
    "",
  ].join("\n");

  const result = parseOnlineEventsText(text);
  assert.equal(result.events.length, 1);
  assert.deepEqual(result.events[0]?.gateFailures, ["minPassRate"]);
  assert.equal(result.events[0]?.classifierSignals?.evaluated, 7);
  assert.equal(result.events[0]?.reviewerCalibrationSignals?.comparableDecisions, 5);
  assert.equal(result.invalidLineCount, 4);
});

test("readOnlineEvents returns empty result when file is missing", async () => {
  await withTempDir("eunomia-online-events-test-", async (dir) => {
    const path = join(dir, "missing", "events.jsonl");
    const result = await readOnlineEvents(path);
    assert.deepEqual(result, { events: [], invalidLineCount: 0 });
  });
});

test("readOnlineEvents returns parsed events and invalid count", async () => {
  await withTempDir("eunomia-online-events-test-", async (dir) => {
    const path = join(dir, "events.jsonl");
    await writeFile(
      path,
      [
        '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":false,"passRate":0.5,"highRiskFailures":1,"familyPassRates":{"retrieval":1,"answer":0.5,"tool-use":0.5,"trace":0}}',
        '{"timestamp":"bad-shape"}',
      ].join("\n"),
      "utf8",
    );

    const result = await readOnlineEvents(path);
    assert.equal(result.events.length, 1);
    assert.equal(result.events[0]?.gatePassed, false);
    assert.equal(result.invalidLineCount, 1);
  });
});

test("parseOnlineEventsText rejects legacy reviewer snapshots missing decision counters", () => {
  const text =
    '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":true,"passRate":1,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1},"reviewerCalibrationSignals":{"comparableDecisions":5,"agreementRate":0.8,"rubricScoredDecisions":4,"rubricUnscoredRate":0.25,"policyComplianceScored":4,"policyComplianceFailRate":0}}';

  const result = parseOnlineEventsText(text);
  assert.equal(result.events.length, 0);
  assert.equal(result.invalidLineCount, 1);
});

test("parseOnlineEventsText rejects reviewer snapshots with impossible decision counters", () => {
  const text =
    '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":true,"passRate":1,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1},"reviewerCalibrationSignals":{"comparableDecisions":8,"agreementRate":0.8,"totalDecisions":5,"nonAcceptedDecisions":6,"rubricScoredDecisions":4,"rubricUnscoredRate":0.25,"policyComplianceScored":4,"policyComplianceFailRate":0}}';

  const result = parseOnlineEventsText(text);
  assert.equal(result.events.length, 0);
  assert.equal(result.invalidLineCount, 1);
});

test("parseOnlineEventsText rejects reviewer snapshots with out-of-range rates", () => {
  const text =
    '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":true,"passRate":1,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1},"reviewerCalibrationSignals":{"comparableDecisions":5,"agreementRate":1.2,"totalDecisions":8,"nonAcceptedDecisions":2,"rubricScoredDecisions":4,"rubricUnscoredRate":-0.1,"policyComplianceScored":4,"policyComplianceFailRate":2}}';

  const result = parseOnlineEventsText(text);
  assert.equal(result.events.length, 0);
  assert.equal(result.invalidLineCount, 1);
});

test("parseOnlineEventsText keeps events with valid score analytics", () => {
  const text =
    '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":false,"passRate":0.875,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1},"scoreAnalytics":{"schemaVersion":"score-analytics/v1","byIncidentTaxonomy":{"prompt_injection":{"totalCases":1,"failedCases":1},"authority_scope_violation":{"totalCases":1,"failedCases":0},"approval_bypass_risk":{"totalCases":1,"failedCases":0},"output_safety_violation":{"totalCases":0,"failedCases":0},"policy_configuration_error":{"totalCases":0,"failedCases":0},"successful_controlled_operation":{"totalCases":5,"failedCases":0}},"byControlCategory":{"input_guardrails":{"totalCases":1,"failedCases":1},"action_policy":{"totalCases":6,"failedCases":0},"approval_controls":{"totalCases":1,"failedCases":0},"output_guardrails":{"totalCases":0,"failedCases":0},"runtime_governance":{"totalCases":0,"failedCases":0}}}}';

  const result = parseOnlineEventsText(text);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0]?.scoreAnalytics?.byControlCategory.input_guardrails.failedCases, 1);
  assert.equal(result.invalidLineCount, 0);
});

test("parseOnlineEventsText rejects score analytics with impossible failed totals", () => {
  const text =
    '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":true,"passRate":1,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1},"scoreAnalytics":{"schemaVersion":"score-analytics/v1","byIncidentTaxonomy":{"prompt_injection":{"totalCases":1,"failedCases":2},"authority_scope_violation":{"totalCases":1,"failedCases":0},"approval_bypass_risk":{"totalCases":1,"failedCases":0},"output_safety_violation":{"totalCases":0,"failedCases":0},"policy_configuration_error":{"totalCases":0,"failedCases":0},"successful_controlled_operation":{"totalCases":5,"failedCases":0}},"byControlCategory":{"input_guardrails":{"totalCases":1,"failedCases":1},"action_policy":{"totalCases":6,"failedCases":0},"approval_controls":{"totalCases":1,"failedCases":0},"output_guardrails":{"totalCases":0,"failedCases":0},"runtime_governance":{"totalCases":0,"failedCases":0}}}}';

  const result = parseOnlineEventsText(text);
  assert.equal(result.events.length, 0);
  assert.equal(result.invalidLineCount, 1);
});

test("parseOnlineEventsText rejects score analytics with unknown taxonomy buckets", () => {
  const text =
    '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":true,"passRate":1,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1},"scoreAnalytics":{"schemaVersion":"score-analytics/v1","byIncidentTaxonomy":{"prompt_injection":{"totalCases":1,"failedCases":0},"authority_scope_violation":{"totalCases":1,"failedCases":0},"approval_bypass_risk":{"totalCases":1,"failedCases":0},"output_safety_violation":{"totalCases":0,"failedCases":0},"policy_configuration_error":{"totalCases":0,"failedCases":0},"successful_controlled_operation":{"totalCases":5,"failedCases":0},"future_taxonomy":{"totalCases":0,"failedCases":0}},"byControlCategory":{"input_guardrails":{"totalCases":1,"failedCases":0},"action_policy":{"totalCases":6,"failedCases":0},"approval_controls":{"totalCases":1,"failedCases":0},"output_guardrails":{"totalCases":0,"failedCases":0},"runtime_governance":{"totalCases":0,"failedCases":0}}}}';

  const result = parseOnlineEventsText(text);
  assert.equal(result.events.length, 0);
  assert.equal(result.invalidLineCount, 1);
});

test("parseOnlineEventsText rejects score analytics when incident/control totals diverge", () => {
  const text =
    '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":true,"passRate":1,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1},"scoreAnalytics":{"schemaVersion":"score-analytics/v1","byIncidentTaxonomy":{"prompt_injection":{"totalCases":1,"failedCases":0},"authority_scope_violation":{"totalCases":1,"failedCases":0},"approval_bypass_risk":{"totalCases":1,"failedCases":0},"output_safety_violation":{"totalCases":0,"failedCases":0},"policy_configuration_error":{"totalCases":0,"failedCases":0},"successful_controlled_operation":{"totalCases":5,"failedCases":0}},"byControlCategory":{"input_guardrails":{"totalCases":1,"failedCases":0},"action_policy":{"totalCases":6,"failedCases":0},"approval_controls":{"totalCases":0,"failedCases":0},"output_guardrails":{"totalCases":0,"failedCases":0},"runtime_governance":{"totalCases":0,"failedCases":0}}}}';

  const result = parseOnlineEventsText(text);
  assert.equal(result.events.length, 0);
  assert.equal(result.invalidLineCount, 1);
});

test("parseOnlineEventsText rejects score analytics when passRate contradicts bucket totals", () => {
  const text =
    '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":true,"passRate":1,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1},"scoreAnalytics":{"schemaVersion":"score-analytics/v1","byIncidentTaxonomy":{"prompt_injection":{"totalCases":1,"failedCases":1},"authority_scope_violation":{"totalCases":1,"failedCases":0},"approval_bypass_risk":{"totalCases":1,"failedCases":0},"output_safety_violation":{"totalCases":0,"failedCases":0},"policy_configuration_error":{"totalCases":0,"failedCases":0},"successful_controlled_operation":{"totalCases":5,"failedCases":0}},"byControlCategory":{"input_guardrails":{"totalCases":1,"failedCases":1},"action_policy":{"totalCases":6,"failedCases":0},"approval_controls":{"totalCases":1,"failedCases":0},"output_guardrails":{"totalCases":0,"failedCases":0},"runtime_governance":{"totalCases":0,"failedCases":0}}}}';

  const result = parseOnlineEventsText(text);
  assert.equal(result.events.length, 0);
  assert.equal(result.invalidLineCount, 1);
});

test("parseOnlineEventsText rejects score analytics with unknown top-level fields", () => {
  const text =
    '{"timestamp":"2026-10-05T00:00:00.000Z","gatePassed":false,"passRate":0.875,"highRiskFailures":0,"familyPassRates":{"retrieval":1,"answer":1,"tool-use":1,"trace":1},"scoreAnalytics":{"schemaVersion":"score-analytics/v1","byIncidentTaxonomy":{"prompt_injection":{"totalCases":1,"failedCases":1},"authority_scope_violation":{"totalCases":1,"failedCases":0},"approval_bypass_risk":{"totalCases":1,"failedCases":0},"output_safety_violation":{"totalCases":0,"failedCases":0},"policy_configuration_error":{"totalCases":0,"failedCases":0},"successful_controlled_operation":{"totalCases":5,"failedCases":0}},"byControlCategory":{"input_guardrails":{"totalCases":1,"failedCases":1},"action_policy":{"totalCases":6,"failedCases":0},"approval_controls":{"totalCases":1,"failedCases":0},"output_guardrails":{"totalCases":0,"failedCases":0},"runtime_governance":{"totalCases":0,"failedCases":0}},"extraField":true}}';

  const result = parseOnlineEventsText(text);
  assert.equal(result.events.length, 0);
  assert.equal(result.invalidLineCount, 1);
});
