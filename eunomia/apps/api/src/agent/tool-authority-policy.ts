import type { Intent } from "./intent-classifier.js";

export interface ToolAuthorityRule {
  tool: ToolName;
  action: string;
  allowedIntents: readonly Intent[];
  requiresReviewerApproval: boolean;
  requiredGuardrails: readonly ["input_precheck", "intent_policy", "output_check"];
}

export type ToolName =
  | "getAccountDetails"
  | "getFscsCoverage"
  | "getAvailableProducts"
  | "compareProducts"
  | "getInterestHistory"
  | "getAccessTimeline"
  | "searchFaq"
  | "getPortfolioOptimisation";

export interface ToolAuthorityDecision {
  allowed: boolean;
  reason: string;
  requiresReviewerApproval: boolean;
}

const GUARDRAILS: readonly ["input_precheck", "intent_policy", "output_check"] = [
  "input_precheck",
  "intent_policy",
  "output_check",
];

function defineRule(
  rule: Omit<ToolAuthorityRule, "allowedIntents" | "requiredGuardrails"> & {
    allowedIntents: Intent[];
  },
): ToolAuthorityRule {
  return Object.freeze({
    ...rule,
    allowedIntents: Object.freeze([...rule.allowedIntents]),
    requiredGuardrails: GUARDRAILS,
  });
}

const TOOL_AUTHORITY_RULES: readonly ToolAuthorityRule[] = Object.freeze([
  defineRule({
    tool: "getAccountDetails",
    action: "read_customer_account_balances",
    allowedIntents: ["balance"],
    requiresReviewerApproval: false,
  }),
  defineRule({
    tool: "getFscsCoverage",
    action: "read_customer_fscs_coverage",
    allowedIntents: ["coverage"],
    requiresReviewerApproval: false,
  }),
  defineRule({
    tool: "getAvailableProducts",
    action: "read_product_catalogue",
    allowedIntents: ["products"],
    requiresReviewerApproval: false,
  }),
  defineRule({
    tool: "getInterestHistory",
    action: "read_customer_interest_history",
    allowedIntents: ["balance"],
    requiresReviewerApproval: false,
  }),
  defineRule({
    tool: "getAccessTimeline",
    action: "read_customer_access_dates",
    allowedIntents: ["balance"],
    requiresReviewerApproval: false,
  }),
  defineRule({
    tool: "compareProducts",
    // The "holdings" comparison reads the customer's own accounts, scoped to them like getAccountDetails.
    action: "read_product_comparison_and_customer_holdings",
    allowedIntents: ["products"],
    requiresReviewerApproval: false,
  }),
  defineRule({
    tool: "searchFaq",
    action: "read_internal_faq_knowledge",
    allowedIntents: ["faq"],
    requiresReviewerApproval: false,
  }),
  defineRule({
    tool: "getPortfolioOptimisation",
    action: "generate_portfolio_allocation_proposal",
    allowedIntents: ["portfolio"],
    requiresReviewerApproval: false,
  }),
]);

export function getToolAuthorityRegistry(): readonly ToolAuthorityRule[] {
  return TOOL_AUTHORITY_RULES;
}

/** The tools a domain can run: those allowed for at least one intent its pack lists. */
export function toolRulesInDomain(intents: readonly Intent[]) {
  return getToolAuthorityRegistry().filter((rule) =>
    rule.allowedIntents.some((intent) => intents.includes(intent)),
  );
}

export function evaluateToolAuthority(intent: Intent, tool: ToolName): ToolAuthorityDecision {
  const rule = TOOL_AUTHORITY_RULES.find((candidate) => candidate.tool === tool);
  if (rule === undefined) {
    return {
      allowed: false,
      reason: `tool ${tool} is not in the authority registry`,
      requiresReviewerApproval: true,
    };
  }

  if (rule.allowedIntents.includes(intent) === false) {
    return {
      allowed: false,
      reason: `tool ${tool} is not authorised for intent ${intent}`,
      requiresReviewerApproval: true,
    };
  }

  return {
    allowed: true,
    reason: "tool allowed by authority registry",
    requiresReviewerApproval: rule.requiresReviewerApproval,
  };
}
