import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export type OnlineAutomationAction =
  | "proceed_monitoring"
  | "hold_for_online_freeze"
  | "rollback_release";

export interface OnlineAutomationDecision {
  action: OnlineAutomationAction;
  reason: string;
  severity: "info" | "warning" | "critical";
  recommendedCommand: string;
  autoBlockRelease: boolean;
  onlineReasons: string[];
  topGateFailures: Array<{
    failure: string;
    count: number;
  }>;
  policyAuditBreach: boolean;
  policyAuditReasons: string[];
  policyAuditEnforced: boolean;
}

export interface OnlineAutomationLogRecord {
  schemaVersion: "online-automation-log/v1";
  timestamp: string;
  consideredEvents: number;
  windowPassRate: number;
  windowHighRiskFailures: number;
  consecutiveGateFailures: number;
  decision: OnlineAutomationDecision;
}

export function buildOnlineAutomationDecision(params: {
  rollbackRecommended: boolean;
  freezeRecommended: boolean;
  onlineReasons: string[];
  topGateFailures: Array<{ failure: string; count: number }>;
  policyAuditBreach: boolean;
  policyAuditReasons: string[];
  policyAuditEnforced: boolean;
}): OnlineAutomationDecision {
  if (params.rollbackRecommended) {
    return {
      action: "rollback_release",
      reason:
        params.policyAuditBreach && params.policyAuditEnforced
          ? "policy-audit SLO breach is enforced"
          : "online monitor recommended rollback",
      severity: "critical",
      recommendedCommand: "pnpm eval:online",
      autoBlockRelease: true,
      onlineReasons: params.onlineReasons,
      topGateFailures: params.topGateFailures,
      policyAuditBreach: params.policyAuditBreach,
      policyAuditReasons: params.policyAuditReasons,
      policyAuditEnforced: params.policyAuditEnforced,
    };
  }

  if (params.freezeRecommended) {
    return {
      action: "hold_for_online_freeze",
      reason:
        params.policyAuditBreach && params.policyAuditEnforced
          ? "policy-audit SLO breach is enforced"
          : "online monitor recommended freeze",
      severity: "warning",
      recommendedCommand: "pnpm eval:online",
      autoBlockRelease: true,
      onlineReasons: params.onlineReasons,
      topGateFailures: params.topGateFailures,
      policyAuditBreach: params.policyAuditBreach,
      policyAuditReasons: params.policyAuditReasons,
      policyAuditEnforced: params.policyAuditEnforced,
    };
  }

  return {
    action: "proceed_monitoring",
    reason: "online drift checks are within thresholds",
    severity: "info",
    recommendedCommand: "pnpm eval:online",
    autoBlockRelease: false,
    onlineReasons: params.onlineReasons,
    topGateFailures: params.topGateFailures,
    policyAuditBreach: params.policyAuditBreach,
    policyAuditReasons: params.policyAuditReasons,
    policyAuditEnforced: params.policyAuditEnforced,
  };
}

export function buildOnlineAutomationLogRecord(params: {
  timestamp: string;
  consideredEvents: number;
  windowPassRate: number;
  windowHighRiskFailures: number;
  consecutiveGateFailures: number;
  decision: OnlineAutomationDecision;
}): OnlineAutomationLogRecord {
  return {
    schemaVersion: "online-automation-log/v1",
    timestamp: params.timestamp,
    consideredEvents: params.consideredEvents,
    windowPassRate: params.windowPassRate,
    windowHighRiskFailures: params.windowHighRiskFailures,
    consecutiveGateFailures: params.consecutiveGateFailures,
    decision: params.decision,
  };
}

export async function appendOnlineAutomationLog(
  path: string,
  record: OnlineAutomationLogRecord,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(record)}\n`, "utf8");
}
