/**
 * Pins today's intent policy (E04, policy engine, issue #5): one row per
 * intent, with the decision the rules in action-policy.ts give it. This test
 * documents the rules; it does not change them. A change to any rule makes a
 * row fail on purpose, so the change is seen and reviewed.
 *
 * The full inventory, and what each column means, is in
 * docs/industrialisation/14-e04-policy-inventory.md.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  approvalActionTypesInPolicy,
  evaluateIntentPolicy,
  type IntentPolicyDecision,
} from "./action-policy.js";
import type { Intent } from "./intent-classifier.js";

type Row = Omit<IntentPolicyDecision, "intent" | "reason">;

/** Every intent the classifier can return, and the decision the policy gives it today. */
const TODAY: Record<Intent, Row> = {
  about: {
    allowed: true,
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    approvalActionType: null,
  },
  advice: {
    allowed: false,
    riskTier: "high",
    actionClass: "advice",
    requiresReviewerApproval: false,
    approvalActionType: null,
  },
  balance: {
    allowed: true,
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    approvalActionType: null,
  },
  coverage: {
    allowed: true,
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    approvalActionType: null,
  },
  products: {
    allowed: true,
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    approvalActionType: null,
  },
  record: {
    allowed: true,
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    approvalActionType: null,
  },
  write: {
    allowed: true,
    riskTier: "medium",
    actionClass: "sensitive",
    requiresReviewerApproval: false,
    approvalActionType: null,
  },
  faq: {
    allowed: true,
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    approvalActionType: null,
  },
  portfolio: {
    allowed: true,
    riskTier: "medium",
    actionClass: "advice",
    requiresReviewerApproval: true,
    approvalActionType: "portfolio_spread",
  },
  simulation: {
    allowed: true,
    riskTier: "high",
    actionClass: "sensitive",
    requiresReviewerApproval: true,
    approvalActionType: "run_projection_simulation",
  },
  unknown: {
    allowed: false,
    riskTier: "high",
    actionClass: "sensitive",
    requiresReviewerApproval: false,
    approvalActionType: null,
  },
};

/** The reason each kind of decision carries, for the trace and the audit log. */
function expectedReason(intent: Intent, row: Row): RegExp {
  if (intent === "advice") return /personal advice is outside Eunomia's permissions/;
  if (!row.allowed) return /^default deny for out-of-scope or ambiguous intent$/;
  if (row.requiresReviewerApproval) return /^intent allowed but requires reviewer approval/;
  return /^intent allowed by policy matrix$/;
}

for (const [intent, row] of Object.entries(TODAY) as Array<[Intent, Row]>) {
  test(`intent policy today: ${intent} is ${row.allowed ? "allowed" : "denied"}`, () => {
    const { intent: decided, reason, ...decision } = evaluateIntentPolicy(intent);
    assert.equal(decided, intent);
    assert.deepEqual(decision, row);
    assert.match(reason, expectedReason(intent, row));
  });
}

test("intent policy today: only portfolio and simulation go to a reviewer, each naming its action", () => {
  assert.deepEqual(approvalActionTypesInPolicy(), [
    "portfolio_spread",
    "run_projection_simulation",
  ]);
});

test("deny by default: an action no intent rule covers is refused, as high risk", () => {
  // "transfer_money" is not an intent today; the cast stands for a new intent
  // added to the classifier without a rule in action-policy.ts.
  const decision = evaluateIntentPolicy("transfer_money" as Intent);
  assert.deepEqual(decision, {
    intent: "transfer_money",
    allowed: false,
    reason: "intent is outside the policy matrix",
    riskTier: "high",
    actionClass: "sensitive",
    requiresReviewerApproval: false,
    approvalActionType: null,
  });
});
