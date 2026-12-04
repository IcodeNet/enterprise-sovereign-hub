import test from "node:test";
import assert from "node:assert/strict";
import { buildMonitorConfigFromEnv } from "./monitor-config.js";

test("buildMonitorConfigFromEnv keeps defaults when env is empty", () => {
  const config = buildMonitorConfigFromEnv({});

  assert.deepEqual(config, {
    eventsPath: "./data/online-eval-events.jsonl",
    policyAuditPath: "./data/policy-audit.jsonl",
    onlineAutomationDecisionsPath: "./data/online-automation-decisions.jsonl",
    warnings: [],
  });
});

test("buildMonitorConfigFromEnv accepts valid overrides", () => {
  const config = buildMonitorConfigFromEnv({
    EUNOMIA_ONLINE_EVAL_EVENTS_PATH: "./tmp/events.jsonl",
    EUNOMIA_POLICY_AUDIT_PATH: "./tmp/policy-audit.jsonl",
    EUNOMIA_ONLINE_AUTOMATION_DECISIONS_PATH: "./tmp/online-automation-decisions.jsonl",
  });

  assert.equal(config.eventsPath, "./tmp/events.jsonl");
  assert.equal(config.policyAuditPath, "./tmp/policy-audit.jsonl");
  assert.equal(config.onlineAutomationDecisionsPath, "./tmp/online-automation-decisions.jsonl");
  assert.deepEqual(config.warnings, []);
});

test("buildMonitorConfigFromEnv falls back on empty values", () => {
  const config = buildMonitorConfigFromEnv({
    EUNOMIA_ONLINE_EVAL_EVENTS_PATH: "",
    EUNOMIA_POLICY_AUDIT_PATH: "\t",
    EUNOMIA_ONLINE_AUTOMATION_DECISIONS_PATH: "",
  });

  assert.equal(config.eventsPath, "./data/online-eval-events.jsonl");
  assert.equal(config.policyAuditPath, "./data/policy-audit.jsonl");
  assert.equal(config.onlineAutomationDecisionsPath, "./data/online-automation-decisions.jsonl");
  assert.deepEqual(
    config.warnings.map((warning) => ({ envVar: warning.envVar, reason: warning.reason })),
    [
      { envVar: "EUNOMIA_ONLINE_EVAL_EVENTS_PATH", reason: "empty_value" },
      { envVar: "EUNOMIA_POLICY_AUDIT_PATH", reason: "empty_value" },
      { envVar: "EUNOMIA_ONLINE_AUTOMATION_DECISIONS_PATH", reason: "empty_value" },
    ],
  );
});
