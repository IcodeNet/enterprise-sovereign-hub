import type { Intent } from "./intent-classifier.js";

export type PolicyRiskTier = "low" | "medium" | "high";
export type PolicyActionClass = "read" | "advice" | "sensitive";
export type ApprovalActionType = "run_projection_simulation" | "portfolio_spread";

export interface IntentPolicyRule {
  intent: Intent;
  riskTier: PolicyRiskTier;
  actionClass: PolicyActionClass;
  requiresReviewerApproval: boolean;
  approvalActionType: ApprovalActionType | null;
  defaultDecision: "allow" | "deny";
  /** Why a denied intent is denied, for the trace and the audit log; a generic reason when absent. */
  denyReason?: string;
}

export interface IntentPolicyDecision {
  intent: Intent;
  allowed: boolean;
  reason: string;
  riskTier: PolicyRiskTier;
  actionClass: PolicyActionClass;
  requiresReviewerApproval: boolean;
  approvalActionType: ApprovalActionType | null;
}

const RULES: Record<Intent, IntentPolicyRule> = {
  /** Describing the assistant reads no customer data and runs no tool. */
  about: {
    intent: "about",
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    approvalActionType: null,
    defaultDecision: "allow",
  },
  /**
   * A personal recommendation is never given (safety floor, decided
   * 2026-11-01): denied, so no tool runs and no figure is shown; the turn
   * replies with a warm decline and a pointer to an adviser.
   */
  advice: {
    intent: "advice",
    riskTier: "high",
    actionClass: "advice",
    requiresReviewerApproval: false,
    approvalActionType: null,
    defaultDecision: "deny",
    denyReason: "personal advice is outside Eunomia's permissions (safety floor)",
  },
  balance: {
    intent: "balance",
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    approvalActionType: null,
    defaultDecision: "allow",
  },
  coverage: {
    intent: "coverage",
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    approvalActionType: null,
    defaultDecision: "allow",
  },
  products: {
    intent: "products",
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    approvalActionType: null,
    defaultDecision: "allow",
  },
  /**
   * The customer's own record, read from the platform's system: a read of
   * their own data only (the customer comes from the sign-in, never the
   * message), like a balance.
   */
  record: {
    intent: "record",
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    approvalActionType: null,
    defaultDecision: "allow",
  },
  /**
   * A change on the platform's system (giving notice): sensitive, so every
   * one is recorded, but no reviewer (owner, 2026-11-27): the customer asked
   * for it, it is their own account, and nothing is sent until they confirm
   * on the card. The turn itself only shows the card; it changes nothing.
   */
  write: {
    intent: "write",
    riskTier: "medium",
    actionClass: "sensitive",
    requiresReviewerApproval: false,
    approvalActionType: null,
    defaultDecision: "allow",
  },
  faq: {
    intent: "faq",
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    approvalActionType: null,
    defaultDecision: "allow",
  },
  /**
   * A personal spread across products: shown only after the customer's
   * recorded consent and a reviewer's approval (decided 2026-11-02).
   */
  portfolio: {
    intent: "portfolio",
    riskTier: "medium",
    actionClass: "advice",
    requiresReviewerApproval: true,
    approvalActionType: "portfolio_spread",
    defaultDecision: "allow",
  },
  simulation: {
    intent: "simulation",
    riskTier: "high",
    actionClass: "sensitive",
    requiresReviewerApproval: true,
    approvalActionType: "run_projection_simulation",
    defaultDecision: "allow",
  },
  unknown: {
    intent: "unknown",
    riskTier: "high",
    actionClass: "sensitive",
    requiresReviewerApproval: false,
    approvalActionType: null,
    defaultDecision: "deny",
  },
};

/** Every action the policy can send to a reviewer; each needs an executor (checked at start-up). */
export function approvalActionTypesInPolicy(): ApprovalActionType[] {
  const types = Object.values(RULES).flatMap((rule) =>
    rule.approvalActionType === null ? [] : [rule.approvalActionType],
  );
  return [...new Set(types)];
}

export function evaluateIntentPolicy(intent: Intent): IntentPolicyDecision {
  const rule = RULES[intent];
  if (rule === undefined) {
    return {
      intent,
      allowed: false,
      reason: "intent is outside the policy matrix",
      riskTier: "high",
      actionClass: "sensitive",
      requiresReviewerApproval: false,
      approvalActionType: null,
    };
  }

  return rule.defaultDecision === "deny"
    ? {
        intent,
        allowed: false,
        reason: rule.denyReason ?? "default deny for out-of-scope or ambiguous intent",
        riskTier: rule.riskTier,
        actionClass: rule.actionClass,
        requiresReviewerApproval: rule.requiresReviewerApproval,
        approvalActionType: rule.approvalActionType,
      }
    : {
        intent,
        allowed: true,
        reason: rule.requiresReviewerApproval
          ? "intent allowed but requires reviewer approval checkpoint"
          : "intent allowed by policy matrix",
        riskTier: rule.riskTier,
        actionClass: rule.actionClass,
        requiresReviewerApproval: rule.requiresReviewerApproval,
        approvalActionType: rule.approvalActionType,
      };
}
