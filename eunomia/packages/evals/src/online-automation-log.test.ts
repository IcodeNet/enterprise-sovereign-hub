import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  appendOnlineAutomationLog,
  buildOnlineAutomationDecision,
  buildOnlineAutomationLogRecord,
} from "./online-automation-log.js";
import { withTempDir } from "./test-temp-dir.js";

test("buildOnlineAutomationDecision returns rollback when rollback is recommended", () => {
  const decision = buildOnlineAutomationDecision({
    rollbackRecommended: true,
    freezeRecommended: true,
    onlineReasons: ["windowHighRiskFailures 1 exceeds 0"],
    topGateFailures: [{ failure: "minPassRate", count: 2 }],
    policyAuditBreach: false,
    policyAuditReasons: [],
    policyAuditEnforced: false,
  });

  assert.equal(decision.action, "rollback_release");
  assert.equal(decision.autoBlockRelease, true);
  assert.equal(decision.severity, "critical");
});

test("buildOnlineAutomationDecision returns freeze hold when only freeze is recommended", () => {
  const decision = buildOnlineAutomationDecision({
    rollbackRecommended: false,
    freezeRecommended: true,
    onlineReasons: ["windowPassRate 0.91 is below 0.95"],
    topGateFailures: [],
    policyAuditBreach: false,
    policyAuditReasons: [],
    policyAuditEnforced: false,
  });

  assert.equal(decision.action, "hold_for_online_freeze");
  assert.equal(decision.autoBlockRelease, true);
  assert.equal(decision.severity, "warning");
});

test("buildOnlineAutomationDecision returns proceed when online checks are healthy", () => {
  const decision = buildOnlineAutomationDecision({
    rollbackRecommended: false,
    freezeRecommended: false,
    onlineReasons: ["online drift checks are within thresholds"],
    topGateFailures: [],
    policyAuditBreach: false,
    policyAuditReasons: [],
    policyAuditEnforced: false,
  });

  assert.equal(decision.action, "proceed_monitoring");
  assert.equal(decision.autoBlockRelease, false);
  assert.equal(decision.severity, "info");
});

test("appendOnlineAutomationLog writes one JSONL record", async () => {
  await withTempDir("eunomia-online-automation-log-", async (sandboxDir) => {
    const logPath = join(sandboxDir, "online-automation-decisions.jsonl");

    const record = buildOnlineAutomationLogRecord({
      timestamp: "2026-01-01T00:00:00.000Z",
      consideredEvents: 20,
      windowPassRate: 0.95,
      windowHighRiskFailures: 0,
      consecutiveGateFailures: 0,
      decision: buildOnlineAutomationDecision({
        rollbackRecommended: false,
        freezeRecommended: false,
        onlineReasons: ["online drift checks are within thresholds"],
        topGateFailures: [],
        policyAuditBreach: false,
        policyAuditReasons: [],
        policyAuditEnforced: false,
      }),
    });

    await appendOnlineAutomationLog(logPath, record);

    const written = await readFile(logPath, "utf8");
    const line = written.trim().split("\n")[0];
    const parsed = JSON.parse(line ?? "{}") as {
      schemaVersion?: string;
      decision?: { action?: string };
    };
    assert.equal(parsed.schemaVersion, "online-automation-log/v1");
    assert.equal(parsed.decision?.action, "proceed_monitoring");
  });
});
