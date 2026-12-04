type Env = Record<string, string | undefined>;

type MonitorConfigWarningReason = "empty_value";

export interface MonitorConfigWarning {
  envVar: string;
  reason: MonitorConfigWarningReason;
  value: string;
  fallbackValue: string;
}

export interface MonitorConfig {
  eventsPath: string;
  policyAuditPath: string;
  onlineAutomationDecisionsPath: string;
  warnings: MonitorConfigWarning[];
}

const defaults = {
  eventsPath: "./data/online-eval-events.jsonl",
  policyAuditPath: "./data/policy-audit.jsonl",
  onlineAutomationDecisionsPath: "./data/online-automation-decisions.jsonl",
};

function readPath(
  env: Env,
  warnings: MonitorConfigWarning[],
  envVar: string,
  fallbackValue: string,
): string {
  const rawValue = env[envVar];
  if (rawValue === undefined) {
    return fallbackValue;
  }

  if (rawValue.trim() === "") {
    warnings.push({
      envVar,
      reason: "empty_value",
      value: rawValue,
      fallbackValue,
    });
    return fallbackValue;
  }

  return rawValue;
}

export function buildMonitorConfigFromEnv(env: Env = process.env): MonitorConfig {
  const warnings: MonitorConfigWarning[] = [];

  return {
    eventsPath: readPath(env, warnings, "EUNOMIA_ONLINE_EVAL_EVENTS_PATH", defaults.eventsPath),
    policyAuditPath: readPath(env, warnings, "EUNOMIA_POLICY_AUDIT_PATH", defaults.policyAuditPath),
    onlineAutomationDecisionsPath: readPath(
      env,
      warnings,
      "EUNOMIA_ONLINE_AUTOMATION_DECISIONS_PATH",
      defaults.onlineAutomationDecisionsPath,
    ),
    warnings,
  };
}
