import assert from "node:assert/strict";
import test from "node:test";
import { readOnlineGateSignals } from "./full-gate-signals.js";

test("readOnlineGateSignals extracts online and policy-audit signal fields", () => {
  const signals = readOnlineGateSignals({
    releaseSignals: {
      rollbackRecommended: true,
      freezeRecommended: false,
      reasons: ["windowHighRiskFailures 2 exceeds 0", 1],
    },
    liveSignals: {
      gateFailureSignals: {
        topFailures: [
          { failure: "minPassRate", count: 3 },
          { failure: "bad", count: "x" },
        ],
      },
    },
    policyAuditSlo: {
      policy: { enforced: true },
      summary: {
        breached: true,
        reasons: ["policy-audit issues 2 exceeds threshold 0"],
      },
    },
  });

  assert.equal(signals.rollbackRecommended, true);
  assert.equal(signals.freezeRecommended, false);
  assert.deepEqual(signals.onlineReasons, ["windowHighRiskFailures 2 exceeds 0"]);
  assert.deepEqual(signals.topGateFailures, [{ failure: "minPassRate", count: 3 }]);
  assert.equal(signals.policyAuditBreach, true);
  assert.deepEqual(signals.policyAuditReasons, ["policy-audit issues 2 exceeds threshold 0"]);
  assert.equal(signals.policyAuditEnforced, true);
});

test("readOnlineGateSignals falls back to legacy summary fields", () => {
  const signals = readOnlineGateSignals({
    summary: {
      rollbackRecommended: true,
      freezeRecommended: false,
      reasons: ["legacy-reason"],
      gateFailureSignals: {
        topFailures: [{ failure: "minPassRate", count: 1 }],
      },
    },
  });

  assert.equal(signals.rollbackRecommended, true);
  assert.equal(signals.freezeRecommended, false);
  assert.deepEqual(signals.onlineReasons, ["legacy-reason"]);
  assert.deepEqual(signals.topGateFailures, [{ failure: "minPassRate", count: 1 }]);
});

test("readOnlineGateSignals defaults malformed payload fields safely", () => {
  const signals = readOnlineGateSignals({
    summary: {
      rollbackRecommended: "yes",
      freezeRecommended: null,
      reasons: "bad",
      gateFailureSignals: {
        topFailures: [{ failure: "minPassRate" }],
      },
    },
    policyAuditSlo: {
      policy: { enforced: "true" },
      summary: {
        breached: "true",
        reasons: ["a", 1],
      },
    },
  });

  assert.equal(signals.rollbackRecommended, false);
  assert.equal(signals.freezeRecommended, false);
  assert.deepEqual(signals.onlineReasons, []);
  assert.deepEqual(signals.topGateFailures, []);
  assert.equal(signals.policyAuditBreach, false);
  assert.deepEqual(signals.policyAuditReasons, ["a"]);
  assert.equal(signals.policyAuditEnforced, false);
});
