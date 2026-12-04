import { readOnlineGateSignals } from "./full-gate-signals.js";

export type FullGateCheckKey =
  | "preflight"
  | "offline"
  | "reviewQueueRouting"
  | "online"
  | "onlineEventsHygiene";

export interface EvalCliRun {
  modulePath: string;
  args: string[];
  exitCode: number;
  stdout: string;
  stderr: string;
  payload: Record<string, unknown>;
}

export interface EvalCliModuleSpec {
  key: FullGateCheckKey;
  modulePath: string;
  args?: string[];
}

export interface FullGateStatus {
  gatePassed: boolean;
  checkStatuses: Record<FullGateCheckKey, boolean>;
  failedChecks: FullGateCheckKey[];
}

export type ReleaseDecisionAction =
  | "proceed"
  | "hold_for_preflight_probe"
  | "hold_for_offline_regression"
  | "rollback_release"
  | "hold_for_online_freeze"
  | "hold_for_policy_audit_slo"
  | "repair_online_events"
  | "hold_for_failed_gate";

export interface ReleaseDecision {
  action: ReleaseDecisionAction;
  reason: string;
  blockingChecks: FullGateCheckKey[];
  severity: "info" | "warning" | "critical";
  recommendedCommand: string;
  autoBlockRelease: boolean;
  onlineReasons: string[];
  topGateFailures: Array<{
    failure: string;
    count: number;
  }>;
  policyAuditReasons: string[];
  policyAuditBreach: boolean;
}

export const fullGateModuleSpecs: EvalCliModuleSpec[] = [
  { key: "preflight", modulePath: "src/preflight-probe.ts" },
  { key: "offline", modulePath: "src/offline-gate-runner.ts" },
  { key: "reviewQueueRouting", modulePath: "src/route-review-queues-cli.ts" },
  { key: "online", modulePath: "src/online-drift-monitor.ts" },
  {
    key: "onlineEventsHygiene",
    modulePath: "src/online-events-sanitizer-cli.ts",
    args: ["--dry-run", "--strict"],
  },
];

export function evaluateFullGateStatus(
  runByKey: Record<FullGateCheckKey, EvalCliRun>,
): FullGateStatus {
  const checkStatuses: Record<FullGateCheckKey, boolean> = {
    preflight: runByKey.preflight.exitCode === 0,
    offline: runByKey.offline.exitCode === 0,
    reviewQueueRouting: runByKey.reviewQueueRouting.exitCode === 0,
    online: runByKey.online.exitCode === 0,
    onlineEventsHygiene: runByKey.onlineEventsHygiene.exitCode === 0,
  };
  const failedChecks = (Object.entries(checkStatuses) as Array<[FullGateCheckKey, boolean]>)
    .filter(([, passed]) => passed === false)
    .map(([key]) => key);

  return {
    gatePassed: failedChecks.length === 0,
    checkStatuses,
    failedChecks,
  };
}

export function buildReleaseDecision(
  gateStatus: FullGateStatus,
  runByKey: Record<FullGateCheckKey, EvalCliRun>,
): ReleaseDecision {
  if (gateStatus.gatePassed) {
    return {
      action: "proceed",
      reason: "all gate checks passed",
      blockingChecks: [],
      severity: "info",
      recommendedCommand: "pnpm eval:gate",
      autoBlockRelease: false,
      onlineReasons: [],
      topGateFailures: [],
      policyAuditReasons: [],
      policyAuditBreach: false,
    };
  }

  const failedChecks = gateStatus.failedChecks;

  if (failedChecks.includes("preflight")) {
    return {
      action: "hold_for_preflight_probe",
      reason: "eval preflight probe failed",
      blockingChecks: failedChecks,
      severity: "critical",
      recommendedCommand: "pnpm eval:preflight",
      autoBlockRelease: true,
      onlineReasons: [],
      topGateFailures: [],
      policyAuditReasons: [],
      policyAuditBreach: false,
    };
  }

  if (failedChecks.includes("offline")) {
    return {
      action: "hold_for_offline_regression",
      reason: "offline eval gate failed",
      blockingChecks: failedChecks,
      severity: "critical",
      recommendedCommand: "pnpm eval:run",
      autoBlockRelease: true,
      onlineReasons: [],
      topGateFailures: [],
      policyAuditReasons: [],
      policyAuditBreach: false,
    };
  }

  if (failedChecks.includes("reviewQueueRouting")) {
    return {
      action: "hold_for_failed_gate",
      reason: "review queue routing job failed",
      blockingChecks: failedChecks,
      severity: "critical",
      recommendedCommand: "pnpm --filter @eunomia/evals eval:route-review-queues",
      autoBlockRelease: true,
      onlineReasons: [],
      topGateFailures: [],
      policyAuditReasons: [],
      policyAuditBreach: false,
    };
  }

  if (failedChecks.includes("onlineEventsHygiene")) {
    return {
      action: "repair_online_events",
      reason: "online events hygiene check found malformed lines",
      blockingChecks: failedChecks,
      severity: "warning",
      recommendedCommand: "pnpm eval:online:sanitize",
      autoBlockRelease: true,
      onlineReasons: [],
      topGateFailures: [],
      policyAuditReasons: [],
      policyAuditBreach: false,
    };
  }

  if (failedChecks.includes("online")) {
    const {
      rollbackRecommended,
      freezeRecommended,
      onlineReasons,
      topGateFailures,
      policyAuditBreach,
      policyAuditReasons,
      policyAuditEnforced,
    } = readOnlineGateSignals(runByKey.online.payload);

    if (policyAuditBreach && policyAuditEnforced) {
      return {
        action: "hold_for_policy_audit_slo",
        reason: "policy-audit SLO breach is enforced",
        blockingChecks: failedChecks,
        severity: "critical",
        recommendedCommand: "pnpm eval:online",
        autoBlockRelease: true,
        onlineReasons,
        topGateFailures,
        policyAuditReasons,
        policyAuditBreach,
      };
    }

    if (rollbackRecommended) {
      return {
        action: "rollback_release",
        reason: "online monitor recommended rollback",
        blockingChecks: failedChecks,
        severity: "critical",
        recommendedCommand: "pnpm eval:online",
        autoBlockRelease: true,
        onlineReasons,
        topGateFailures,
        policyAuditReasons,
        policyAuditBreach,
      };
    }

    if (freezeRecommended) {
      return {
        action: "hold_for_online_freeze",
        reason: "online monitor recommended freeze",
        blockingChecks: failedChecks,
        severity: "warning",
        recommendedCommand: "pnpm eval:online",
        autoBlockRelease: true,
        onlineReasons,
        topGateFailures,
        policyAuditReasons,
        policyAuditBreach,
      };
    }

    return {
      action: "hold_for_failed_gate",
      reason: "online monitor failed without explicit rollback or freeze recommendation",
      blockingChecks: failedChecks,
      severity: "warning",
      recommendedCommand: "pnpm eval:online",
      autoBlockRelease: true,
      onlineReasons,
      topGateFailures,
      policyAuditReasons,
      policyAuditBreach,
    };
  }

  return {
    action: "hold_for_failed_gate",
    reason: "at least one gate check failed",
    blockingChecks: failedChecks,
    severity: "critical",
    recommendedCommand: "pnpm eval:gate",
    autoBlockRelease: true,
    onlineReasons: [],
    topGateFailures: [],
    policyAuditReasons: [],
    policyAuditBreach: false,
  };
}
