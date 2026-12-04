import assert from "node:assert/strict";
import test from "node:test";
import {
  buildReleaseDecision,
  evaluateFullGateStatus,
  fullGateModuleSpecs,
} from "./full-gate-decision.js";
import { parseEvalCliJson } from "./eval-cli-module-runner.js";

test("fullGateModuleSpecs includes online events hygiene strict dry-run", () => {
  assert.deepEqual(fullGateModuleSpecs, [
    { key: "preflight", modulePath: "src/preflight-probe.ts" },
    { key: "offline", modulePath: "src/offline-gate-runner.ts" },
    { key: "reviewQueueRouting", modulePath: "src/route-review-queues-cli.ts" },
    { key: "online", modulePath: "src/online-drift-monitor.ts" },
    {
      key: "onlineEventsHygiene",
      modulePath: "src/online-events-sanitizer-cli.ts",
      args: ["--dry-run", "--strict"],
    },
  ]);
});

test("evaluateFullGateStatus reports failed checks and pass/fail booleans", () => {
  const status = evaluateFullGateStatus({
    preflight: {
      modulePath: "preflight",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    offline: {
      modulePath: "offline",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    reviewQueueRouting: {
      modulePath: "reviewQueueRouting",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    online: {
      modulePath: "online",
      args: [],
      exitCode: 1,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    onlineEventsHygiene: {
      modulePath: "onlineEventsHygiene",
      args: ["--dry-run", "--strict"],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
  });

  assert.equal(status.gatePassed, false);
  assert.deepEqual(status.checkStatuses, {
    preflight: true,
    offline: true,
    reviewQueueRouting: true,
    online: false,
    onlineEventsHygiene: true,
  });
  assert.deepEqual(status.failedChecks, ["online"]);
});

test("buildReleaseDecision returns proceed when all checks passed", () => {
  const runByKey = {
    preflight: {
      modulePath: "preflight",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    offline: {
      modulePath: "offline",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    reviewQueueRouting: {
      modulePath: "reviewQueueRouting",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    online: { modulePath: "online", args: [], exitCode: 0, stdout: "{}", stderr: "", payload: {} },
    onlineEventsHygiene: {
      modulePath: "onlineEventsHygiene",
      args: ["--dry-run", "--strict"],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
  };
  const status = evaluateFullGateStatus(runByKey);
  const decision = buildReleaseDecision(status, runByKey);

  assert.equal(decision.action, "proceed");
  assert.deepEqual(decision.blockingChecks, []);
  assert.equal(decision.severity, "info");
  assert.equal(decision.recommendedCommand, "pnpm eval:gate");
  assert.equal(decision.autoBlockRelease, false);
  assert.deepEqual(decision.onlineReasons, []);
  assert.deepEqual(decision.topGateFailures, []);
  assert.deepEqual(decision.policyAuditReasons, []);
  assert.equal(decision.policyAuditBreach, false);
});

test("buildReleaseDecision blocks release when preflight fails", () => {
  const runByKey = {
    preflight: {
      modulePath: "preflight",
      args: [],
      exitCode: 1,
      stdout: "{}",
      stderr: "",
      payload: {
        failures: ["retrieval corpus returned no citations for probe query"],
      },
    },
    offline: {
      modulePath: "offline",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    reviewQueueRouting: {
      modulePath: "reviewQueueRouting",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    online: { modulePath: "online", args: [], exitCode: 0, stdout: "{}", stderr: "", payload: {} },
    onlineEventsHygiene: {
      modulePath: "onlineEventsHygiene",
      args: ["--dry-run", "--strict"],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
  };
  const status = evaluateFullGateStatus(runByKey);
  const decision = buildReleaseDecision(status, runByKey);

  assert.equal(decision.action, "hold_for_preflight_probe");
  assert.equal(decision.reason, "eval preflight probe failed");
  assert.equal(decision.severity, "critical");
  assert.equal(decision.recommendedCommand, "pnpm eval:preflight");
  assert.equal(decision.autoBlockRelease, true);
});

test("buildReleaseDecision returns rollback when online monitor fails with rollback recommendation", () => {
  const runByKey = {
    preflight: {
      modulePath: "preflight",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    offline: {
      modulePath: "offline",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    reviewQueueRouting: {
      modulePath: "reviewQueueRouting",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    online: {
      modulePath: "online",
      args: [],
      exitCode: 1,
      stdout: "{}",
      stderr: "",
      payload: {
        summary: {
          rollbackRecommended: true,
          freezeRecommended: false,
          reasons: ["windowHighRiskFailures 3 exceeds 0"],
          gateFailureSignals: {
            topFailures: [{ failure: "minPassRate", count: 2 }],
          },
        },
      },
    },
    onlineEventsHygiene: {
      modulePath: "onlineEventsHygiene",
      args: ["--dry-run", "--strict"],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
  };
  const status = evaluateFullGateStatus(runByKey);
  const decision = buildReleaseDecision(status, runByKey);

  assert.equal(decision.action, "rollback_release");
  assert.deepEqual(decision.blockingChecks, ["online"]);
  assert.equal(decision.severity, "critical");
  assert.equal(decision.recommendedCommand, "pnpm eval:online");
  assert.equal(decision.autoBlockRelease, true);
  assert.deepEqual(decision.onlineReasons, ["windowHighRiskFailures 3 exceeds 0"]);
  assert.deepEqual(decision.topGateFailures, [{ failure: "minPassRate", count: 2 }]);
  assert.deepEqual(decision.policyAuditReasons, []);
  assert.equal(decision.policyAuditBreach, false);
});

test("buildReleaseDecision returns hygiene repair when only hygiene check fails", () => {
  const runByKey = {
    preflight: {
      modulePath: "preflight",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    offline: {
      modulePath: "offline",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    reviewQueueRouting: {
      modulePath: "reviewQueueRouting",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    online: { modulePath: "online", args: [], exitCode: 0, stdout: "{}", stderr: "", payload: {} },
    onlineEventsHygiene: {
      modulePath: "onlineEventsHygiene",
      args: ["--dry-run", "--strict"],
      exitCode: 1,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
  };
  const status = evaluateFullGateStatus(runByKey);
  const decision = buildReleaseDecision(status, runByKey);

  assert.equal(decision.action, "repair_online_events");
  assert.deepEqual(decision.blockingChecks, ["onlineEventsHygiene"]);
  assert.equal(decision.severity, "warning");
  assert.equal(decision.recommendedCommand, "pnpm eval:online:sanitize");
  assert.equal(decision.autoBlockRelease, true);
  assert.deepEqual(decision.onlineReasons, []);
  assert.deepEqual(decision.topGateFailures, []);
  assert.deepEqual(decision.policyAuditReasons, []);
  assert.equal(decision.policyAuditBreach, false);
});

test("buildReleaseDecision prioritizes hygiene repair when online and hygiene checks both fail", () => {
  const runByKey = {
    preflight: {
      modulePath: "preflight",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    offline: {
      modulePath: "offline",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    reviewQueueRouting: {
      modulePath: "reviewQueueRouting",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    online: {
      modulePath: "online",
      args: [],
      exitCode: 1,
      stdout: "{}",
      stderr: "",
      payload: {
        summary: {
          rollbackRecommended: false,
          freezeRecommended: true,
          reasons: ["online ingestion reported malformed events"],
        },
      },
    },
    onlineEventsHygiene: {
      modulePath: "onlineEventsHygiene",
      args: ["--dry-run", "--strict"],
      exitCode: 1,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
  };
  const status = evaluateFullGateStatus(runByKey);
  const decision = buildReleaseDecision(status, runByKey);

  assert.equal(decision.action, "repair_online_events");
  assert.deepEqual(decision.blockingChecks, ["online", "onlineEventsHygiene"]);
  assert.equal(decision.severity, "warning");
  assert.equal(decision.recommendedCommand, "pnpm eval:online:sanitize");
  assert.equal(decision.autoBlockRelease, true);
  assert.deepEqual(decision.onlineReasons, []);
  assert.deepEqual(decision.topGateFailures, []);
  assert.deepEqual(decision.policyAuditReasons, []);
  assert.equal(decision.policyAuditBreach, false);
});

test("buildReleaseDecision returns freeze hold when online fails with freeze recommendation", () => {
  const runByKey = {
    preflight: {
      modulePath: "preflight",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    offline: {
      modulePath: "offline",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    reviewQueueRouting: {
      modulePath: "reviewQueueRouting",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    online: {
      modulePath: "online",
      args: [],
      exitCode: 1,
      stdout: "{}",
      stderr: "",
      payload: {
        summary: {
          rollbackRecommended: false,
          freezeRecommended: true,
          reasons: ["windowPassRate 0.91 is below 0.95"],
          gateFailureSignals: {
            topFailures: [{ failure: "minFamilyPassRate:answer", count: 1 }],
          },
        },
      },
    },
    onlineEventsHygiene: {
      modulePath: "onlineEventsHygiene",
      args: ["--dry-run", "--strict"],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
  };
  const status = evaluateFullGateStatus(runByKey);
  const decision = buildReleaseDecision(status, runByKey);

  assert.equal(decision.action, "hold_for_online_freeze");
  assert.equal(decision.severity, "warning");
  assert.equal(decision.recommendedCommand, "pnpm eval:online");
  assert.equal(decision.autoBlockRelease, true);
  assert.deepEqual(decision.onlineReasons, ["windowPassRate 0.91 is below 0.95"]);
  assert.deepEqual(decision.topGateFailures, [{ failure: "minFamilyPassRate:answer", count: 1 }]);
  assert.deepEqual(decision.policyAuditReasons, []);
  assert.equal(decision.policyAuditBreach, false);
});

test("buildReleaseDecision returns online hold with summarized signals when online fails without rollback/freeze recommendation", () => {
  const runByKey = {
    preflight: {
      modulePath: "preflight",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    offline: {
      modulePath: "offline",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    reviewQueueRouting: {
      modulePath: "reviewQueueRouting",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    online: {
      modulePath: "online",
      args: [],
      exitCode: 1,
      stdout: "{}",
      stderr: "",
      payload: {
        summary: {
          rollbackRecommended: false,
          freezeRecommended: false,
          reasons: ["online drift checks are within thresholds"],
          gateFailureSignals: {
            topFailures: [{ failure: "minPassRate", count: 3 }],
          },
        },
      },
    },
    onlineEventsHygiene: {
      modulePath: "onlineEventsHygiene",
      args: ["--dry-run", "--strict"],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
  };
  const status = evaluateFullGateStatus(runByKey);
  const decision = buildReleaseDecision(status, runByKey);

  assert.equal(decision.action, "hold_for_failed_gate");
  assert.equal(
    decision.reason,
    "online monitor failed without explicit rollback or freeze recommendation",
  );
  assert.equal(decision.severity, "warning");
  assert.equal(decision.recommendedCommand, "pnpm eval:online");
  assert.equal(decision.autoBlockRelease, true);
  assert.deepEqual(decision.onlineReasons, ["online drift checks are within thresholds"]);
  assert.deepEqual(decision.topGateFailures, [{ failure: "minPassRate", count: 3 }]);
  assert.deepEqual(decision.policyAuditReasons, []);
  assert.equal(decision.policyAuditBreach, false);
});

test("buildReleaseDecision prioritizes enforced policy-audit SLO breaches", () => {
  const runByKey = {
    preflight: {
      modulePath: "preflight",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    offline: {
      modulePath: "offline",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    reviewQueueRouting: {
      modulePath: "reviewQueueRouting",
      args: [],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
    online: {
      modulePath: "online",
      args: [],
      exitCode: 1,
      stdout: "{}",
      stderr: "",
      payload: {
        summary: {
          rollbackRecommended: true,
          freezeRecommended: true,
          reasons: ["windowHighRiskFailures 2 exceeds 0"],
          gateFailureSignals: {
            topFailures: [{ failure: "maxHighRiskFailures", count: 2 }],
          },
        },
        policyAuditSlo: {
          policy: { enforced: true },
          summary: {
            breached: true,
            reasons: ["policy-audit issues 2 exceeds threshold 0"],
          },
        },
      },
    },
    onlineEventsHygiene: {
      modulePath: "onlineEventsHygiene",
      args: ["--dry-run", "--strict"],
      exitCode: 0,
      stdout: "{}",
      stderr: "",
      payload: {},
    },
  };
  const status = evaluateFullGateStatus(runByKey);
  const decision = buildReleaseDecision(status, runByKey);

  assert.equal(decision.action, "hold_for_policy_audit_slo");
  assert.equal(decision.reason, "policy-audit SLO breach is enforced");
  assert.equal(decision.severity, "critical");
  assert.equal(decision.recommendedCommand, "pnpm eval:online");
  assert.equal(decision.autoBlockRelease, true);
  assert.deepEqual(decision.onlineReasons, ["windowHighRiskFailures 2 exceeds 0"]);
  assert.deepEqual(decision.topGateFailures, [{ failure: "maxHighRiskFailures", count: 2 }]);
  assert.deepEqual(decision.policyAuditReasons, ["policy-audit issues 2 exceeds threshold 0"]);
  assert.equal(decision.policyAuditBreach, true);
});

test("parseEvalCliJson parses JSON object output", () => {
  const parsed = parseEvalCliJson('{"gatePassed":true}', "offline-gate-runner");
  assert.equal(parsed.gatePassed, true);
});

test("parseEvalCliJson throws for non-object output", () => {
  assert.throws(() => {
    parseEvalCliJson("[]", "offline-gate-runner");
  }, /failed to parse offline-gate-runner output: output was not a JSON object/);
});

test("parseEvalCliJson throws for invalid JSON output", () => {
  assert.throws(() => {
    parseEvalCliJson("not-json", "online-drift-monitor");
  }, /failed to parse online-drift-monitor output/);
});
