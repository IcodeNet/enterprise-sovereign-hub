interface TopGateFailure {
  failure: string;
  count: number;
}

export interface OnlineGateSignals {
  rollbackRecommended: boolean;
  freezeRecommended: boolean;
  onlineReasons: string[];
  topGateFailures: TopGateFailure[];
  policyAuditBreach: boolean;
  policyAuditReasons: string[];
  policyAuditEnforced: boolean;
}

function readNestedBoolean(payload: Record<string, unknown>, keys: string[]): boolean {
  let current: unknown = payload;
  for (const key of keys) {
    if (typeof current !== "object" || current === null) {
      return false;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current === true;
}

function readNestedStringArray(payload: Record<string, unknown>, keys: string[]): string[] {
  let current: unknown = payload;
  for (const key of keys) {
    if (typeof current !== "object" || current === null) {
      return [];
    }
    current = (current as Record<string, unknown>)[key];
  }

  if (!Array.isArray(current)) {
    return [];
  }

  return current.filter((item): item is string => typeof item === "string");
}

function readTopGateFailures(payload: Record<string, unknown>): TopGateFailure[] {
  let current: unknown = payload;
  for (const key of ["liveSignals", "gateFailureSignals", "topFailures"]) {
    if (typeof current !== "object" || current === null) {
      current = null;
      break;
    }
    current = (current as Record<string, unknown>)[key];
  }

  if (!Array.isArray(current)) {
    current = payload;
    for (const key of ["summary", "gateFailureSignals", "topFailures"]) {
      if (typeof current !== "object" || current === null) {
        return [];
      }
      current = (current as Record<string, unknown>)[key];
    }
  }

  if (!Array.isArray(current)) {
    return [];
  }

  return current.flatMap((item) => {
    if (typeof item !== "object" || item === null) {
      return [];
    }

    const failure = (item as Record<string, unknown>).failure;
    const count = (item as Record<string, unknown>).count;
    if (typeof failure !== "string" || typeof count !== "number") {
      return [];
    }

    return [{ failure, count }];
  });
}

function readRollbackRecommended(payload: Record<string, unknown>): boolean {
  return (
    readNestedBoolean(payload, ["releaseSignals", "rollbackRecommended"]) ||
    readNestedBoolean(payload, ["summary", "rollbackRecommended"])
  );
}

function readFreezeRecommended(payload: Record<string, unknown>): boolean {
  return (
    readNestedBoolean(payload, ["releaseSignals", "freezeRecommended"]) ||
    readNestedBoolean(payload, ["summary", "freezeRecommended"])
  );
}

function readOnlineReasons(payload: Record<string, unknown>): string[] {
  const releaseReasons = readNestedStringArray(payload, ["releaseSignals", "reasons"]);
  if (releaseReasons.length > 0) {
    return releaseReasons;
  }

  return readNestedStringArray(payload, ["summary", "reasons"]);
}

function readPolicyAuditBreach(payload: Record<string, unknown>): boolean {
  let current: unknown = payload;
  for (const key of ["policyAuditSlo", "summary", "breached"]) {
    if (typeof current !== "object" || current === null) {
      return false;
    }
    current = (current as Record<string, unknown>)[key];
  }

  return current === true;
}

function readPolicyAuditReasons(payload: Record<string, unknown>): string[] {
  return readNestedStringArray(payload, ["policyAuditSlo", "summary", "reasons"]);
}

function readPolicyAuditEnforced(payload: Record<string, unknown>): boolean {
  let current: unknown = payload;
  for (const key of ["policyAuditSlo", "policy", "enforced"]) {
    if (typeof current !== "object" || current === null) {
      return false;
    }
    current = (current as Record<string, unknown>)[key];
  }

  return current === true;
}

export function readOnlineGateSignals(payload: Record<string, unknown>): OnlineGateSignals {
  return {
    rollbackRecommended: readRollbackRecommended(payload),
    freezeRecommended: readFreezeRecommended(payload),
    onlineReasons: readOnlineReasons(payload),
    topGateFailures: readTopGateFailures(payload),
    policyAuditBreach: readPolicyAuditBreach(payload),
    policyAuditReasons: readPolicyAuditReasons(payload),
    policyAuditEnforced: readPolicyAuditEnforced(payload),
  };
}
