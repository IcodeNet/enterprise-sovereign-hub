/**
 * Pins today's tool authority rules (E04, policy engine, issue #5): which
 * intent may run which tool, from tool-authority-policy.ts. This test
 * documents the rules; it does not change them. A changed rule fails a row
 * on purpose, so the change is seen and reviewed.
 *
 * The full inventory is in docs/industrialisation/14-e04-policy-inventory.md.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { Intent } from "./intent-classifier.js";
import {
  evaluateToolAuthority,
  getToolAuthorityRegistry,
  type ToolName,
} from "./tool-authority-policy.js";

/** Every tool in the registry today: the action it stands for and the intents that may run it. */
const TODAY: Record<ToolName, { action: string; allowedIntents: Intent[] }> = {
  getAccountDetails: { action: "read_customer_account_balances", allowedIntents: ["balance"] },
  getFscsCoverage: { action: "read_customer_fscs_coverage", allowedIntents: ["coverage"] },
  getAvailableProducts: { action: "read_product_catalogue", allowedIntents: ["products"] },
  getInterestHistory: { action: "read_customer_interest_history", allowedIntents: ["balance"] },
  getAccessTimeline: { action: "read_customer_access_dates", allowedIntents: ["balance"] },
  compareProducts: {
    action: "read_product_comparison_and_customer_holdings",
    allowedIntents: ["products"],
  },
  searchFaq: { action: "read_internal_faq_knowledge", allowedIntents: ["faq"] },
  getPortfolioOptimisation: {
    action: "generate_portfolio_allocation_proposal",
    allowedIntents: ["portfolio"],
  },
};

const ALL_INTENTS: Intent[] = [
  "about",
  "advice",
  "balance",
  "coverage",
  "products",
  "faq",
  "simulation",
  "portfolio",
  "record",
  "write",
  "unknown",
];

test("tool authority today: the registry holds exactly these tools and actions", () => {
  assert.deepEqual(
    Object.fromEntries(
      getToolAuthorityRegistry().map((rule) => [
        rule.tool,
        { action: rule.action, allowedIntents: [...rule.allowedIntents] },
      ]),
    ),
    TODAY,
  );
});

for (const [tool, rule] of Object.entries(TODAY) as Array<[ToolName, (typeof TODAY)[ToolName]]>) {
  test(`tool authority today: ${tool} runs only for ${rule.allowedIntents.join(", ")}`, () => {
    for (const intent of ALL_INTENTS) {
      const decision = evaluateToolAuthority(intent, tool);
      if (rule.allowedIntents.includes(intent)) {
        /**
         * No tool asks for a reviewer at this layer, getPortfolioOptimisation
         * included: the reviewer step for a portfolio is the intent policy's
         * (action-policy.ts), not this registry's.
         */
        assert.deepEqual(decision, {
          allowed: true,
          reason: "tool allowed by authority registry",
          requiresReviewerApproval: false,
        });
      } else {
        assert.deepEqual(decision, {
          allowed: false,
          reason: `tool ${tool} is not authorised for intent ${intent}`,
          requiresReviewerApproval: true,
        });
      }
    }
  });
}

test("deny by default: a tool no rule covers is refused for every intent", () => {
  // "transferFunds" is not a tool today; the cast stands for a tool added without a rule.
  for (const intent of ALL_INTENTS) {
    assert.deepEqual(evaluateToolAuthority(intent, "transferFunds" as ToolName), {
      allowed: false,
      reason: "tool transferFunds is not in the authority registry",
      requiresReviewerApproval: true,
    });
  }
});
