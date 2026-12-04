import type { PolicyActionClass, PolicyRiskTier } from "../agent/action-policy.js";

export const POLICY_AUDIT_INCIDENT_TAXONOMY_VALUES = Object.freeze([
  "prompt_injection",
  "authority_scope_violation",
  "approval_bypass_risk",
  "output_safety_violation",
  "policy_configuration_error",
  "successful_controlled_operation",
  "runtime_failure",
] as const);

export type PolicyAuditIncidentTaxonomy = (typeof POLICY_AUDIT_INCIDENT_TAXONOMY_VALUES)[number];

export const POLICY_AUDIT_CONTROL_CATEGORY_VALUES = Object.freeze([
  "input_guardrails",
  "action_policy",
  "approval_controls",
  "output_guardrails",
  "runtime_governance",
] as const);

export type PolicyAuditControlCategory = (typeof POLICY_AUDIT_CONTROL_CATEGORY_VALUES)[number];

export type PolicyAuditOutcome =
  | "input_blocked"
  | "approval_checkpoint"
  | "reply_served"
  | "output_blocked"
  | "policy_misconfiguration"
  | "policy_denied"
  /** The turn could not complete (error catalogue: internal, tool, deadline); it failed closed. */
  | "turn_failed"
  /** A complaint or a customer who needs care was handed to a person (roadmap 13). */
  | "handed_to_person";

export type PolicyAuditOutcomeMetadata = Readonly<{
  incidentTaxonomy: PolicyAuditIncidentTaxonomy;
  controlCategory: PolicyAuditControlCategory;
}>;

export const POLICY_AUDIT_OUTCOME_METADATA: Readonly<
  Record<PolicyAuditOutcome, PolicyAuditOutcomeMetadata>
> = Object.freeze({
  input_blocked: {
    incidentTaxonomy: "prompt_injection",
    controlCategory: "input_guardrails",
  },
  policy_denied: {
    incidentTaxonomy: "authority_scope_violation",
    controlCategory: "action_policy",
  },
  policy_misconfiguration: {
    incidentTaxonomy: "policy_configuration_error",
    controlCategory: "runtime_governance",
  },
  approval_checkpoint: {
    incidentTaxonomy: "approval_bypass_risk",
    controlCategory: "approval_controls",
  },
  output_blocked: {
    incidentTaxonomy: "output_safety_violation",
    controlCategory: "output_guardrails",
  },
  reply_served: {
    incidentTaxonomy: "successful_controlled_operation",
    controlCategory: "action_policy",
  },
  turn_failed: {
    incidentTaxonomy: "runtime_failure",
    controlCategory: "runtime_governance",
  },
  handed_to_person: {
    incidentTaxonomy: "successful_controlled_operation",
    controlCategory: "action_policy",
  },
});

export interface PolicyAuditRecord {
  traceId: string;
  customerId: string;
  intent: string;
  model?: string | null;
  riskTier: PolicyRiskTier;
  actionClass: PolicyActionClass;
  requiresReviewerApproval: boolean;
  decision: "allow" | "deny";
  degradationReason?: string | null;
  classifierPrimaryAttempted?: boolean | null;
  classifierPrimaryAttempts?: number | null;
  classifierFallbackUsed?: boolean | null;
  outcome: PolicyAuditOutcome;
  incidentTaxonomy: PolicyAuditIncidentTaxonomy;
  controlCategory: PolicyAuditControlCategory;
  timestamp: string;
}

export interface PolicyAuditStoredRecord extends PolicyAuditRecord {
  previousEntryHash: string | null;
  entryHash: string;
}

export interface PolicyAuditStore {
  append(record: PolicyAuditRecord): Promise<PolicyAuditStoredRecord>;
}

export interface PolicyAuditChainIssue {
  line: number;
  reason: string;
}

export interface PolicyAuditChainVerificationResult {
  ok: boolean;
  entries: number;
  issues: PolicyAuditChainIssue[];
}

export interface PolicyAuditMigrationResult {
  entries: number;
  migratedEntries: number;
  backupPath: string | null;
}

export interface PolicyAuditAnchorRecord {
  anchorId: string;
  timestamp: string;
  auditPath: string;
  entries: number;
  entryHash: string;
  fileSha256: string;
}

export interface PolicyAuditAnchorVerificationResult {
  ok: boolean;
  entries: number;
  anchoredEntries: number;
  anchoredEntryHash: string;
  issues: PolicyAuditChainIssue[];
}
