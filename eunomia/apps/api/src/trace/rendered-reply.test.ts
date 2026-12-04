import assert from "node:assert/strict";
import test from "node:test";
import { runAgent } from "../agent/eunomia-agent.js";
import { renderSeenReply } from "./rendered-reply.js";

/**
 * Owner report 2026-11-04: the trace's assistant message held only the
 * sentence, not the card the customer saw. It must hold everything shown.
 */
test("the traced reply holds the card, its table and chart figures, and the suggested questions", async () => {
  const result = await runAgent(
    "How do my savings compare with the platform's products?",
    { customerId: "customer-001" },
    { intent: "products", classifier: "rule" },
    { asOf: "2026-11-04" },
  );
  const seen = renderSeenReply(result);
  assert.ok(seen.startsWith(result.reply));
  assert.match(seen, /\*\*Your savings and products banks list on the platform\*\*/);
  // The side-by-side table, as the page shows it.
  assert.match(seen, /\| Type \| Your account \| Listed by a bank, same type \|/);
  assert.match(seen, /\| Easy access \| Northfield Bank · Easy Access Saver: 3\.6%/);
  // The chart, as its figures: one row per month, one column per series.
  assert.match(seen, /\| Month \| Your accounts \| Same money in the best listed product \|/);
  assert.equal(seen.match(/^\| (May|Jun|Jul|Aug|Sept|Oct) \|/gm)?.length, 6);
  assert.match(seen, /Suggested questions:\n- What are the withdrawal rules and notice periods\?/);
  // The card's source line, as the customer saw it (roadmap item 3).
  assert.match(seen, /Source: Product catalogue and account records · as of \d{4}-\d\d-\d\dT/);
  assert.match(seen, /Facts about each product, not a recommendation\./);
});

test("a plain card is written as its rows; a consent card is included", () => {
  const seen = renderSeenReply({
    reply: "I can sketch a spread once you consent.",
    toolResult: { title: "Account summary", rows: [{ label: "Total", value: "£4,000.00" }] },
    hints: [],
    consentRequest: {
      type: "portfolio_optimisation",
      version: "v1",
      statement: "I agree to Eunomia using my balances to sketch a spread.",
      riskProfiles: ["cautious", "balanced"],
    } as never,
  });
  assert.match(seen, /\*\*Account summary\*\*\n- Total: £4,000\.00/);
  assert.match(seen, /\*\*Consent card\*\*\nI agree to Eunomia/);
  assert.doesNotMatch(seen, /Suggested questions/);
});
