import type { PolicyAuditRecord } from "./contracts.js";

export const POLICY_AUDIT_OUTCOMES = Object.freeze([
  "input_blocked",
  "approval_checkpoint",
  "reply_served",
  "output_blocked",
  "policy_misconfiguration",
  "policy_denied",
  "turn_failed",
  "handed_to_person",
]) as ReadonlyArray<PolicyAuditRecord["outcome"]>;

export const POLICY_AUDIT_STRICT_POLICY = Object.freeze({
  policyId: "policy-audit-strict-outcomes",
  version: "2026-10-04.1",
  owner: "eunomia-risk-controls",
  strictCompatibleOutcomes: Object.freeze([
    "input_blocked",
    "policy_misconfiguration",
    "policy_denied",
  ]) as ReadonlyArray<PolicyAuditRecord["outcome"]>,
});
