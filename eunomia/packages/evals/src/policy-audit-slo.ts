import type { PolicyAuditChainVerificationResult } from "@eunomia/api/policy-audit/contracts.js";

export interface PolicyAuditSloPolicy {
  maxIssues: number;
  requireFile: boolean;
  enforced: boolean;
}

export interface PolicyAuditSloSummary {
  issueCount: number;
  effectiveIssueCount: number;
  missingFile: boolean;
  breached: boolean;
  reasons: string[];
}

export function summarizePolicyAuditSlo(
  verification: PolicyAuditChainVerificationResult,
  policy: PolicyAuditSloPolicy,
): PolicyAuditSloSummary {
  const missingFile = verification.issues.some((issue) => issue.reason === "audit file missing");
  const effectiveIssues = verification.issues.filter(
    (issue) => !(issue.reason === "audit file missing" && !policy.requireFile),
  );

  const reasons: string[] = [];

  if (policy.requireFile && missingFile) {
    reasons.push("policy-audit file is required but missing");
  }

  if (effectiveIssues.length > policy.maxIssues) {
    reasons.push(
      `policy-audit issue count ${effectiveIssues.length} exceeds threshold ${policy.maxIssues}`,
    );
  }

  const breached = reasons.length > 0;
  if (!breached) {
    reasons.push("policy-audit SLO is within thresholds");
  }

  return {
    issueCount: verification.issues.length,
    effectiveIssueCount: effectiveIssues.length,
    missingFile,
    breached,
    reasons,
  };
}
