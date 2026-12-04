import assert from "node:assert/strict";
import test from "node:test";
import { CUSTOMER_QUESTIONS } from "./customer-questions.js";
import { chartKindOf, runAgent, type ToolChart } from "./eunomia-agent.js";

/** The bars of a single-series chart; fails the test if the chart is another kind. */
function barsOf(chart: ToolChart | undefined) {
  assert.equal(chart?.kind, "bars");
  return chart?.kind === "bars" ? chart.bars : [];
}
import { groundingVerifier } from "../verify/live-grounding.js";

const balance = { intent: "balance", classifier: "rule" } as const;
const asOf = "2026-11-04";

test("a balance question asks for a chart only when it says so", () => {
  assert.equal(chartKindOf("What is my balance?"), null);
  assert.equal(chartKindOf(CUSTOMER_QUESTIONS.interestHistory), "interestHistory");
  assert.equal(chartKindOf("what interest did I earn last month"), "interestHistory");
  assert.equal(chartKindOf(CUSTOMER_QUESTIONS.accessTimeline), "accessTimeline");
  assert.equal(chartKindOf("when does my fixed account mature?"), "accessTimeline");
});

test("the interest chart shows six whole months, each figure also in the rows, and is grounded", async () => {
  const result = await runAgent(
    CUSTOMER_QUESTIONS.interestHistory,
    { customerId: "customer-001" },
    balance,
    { asOf },
  );
  assert.equal(result.toolCalled, "getInterestHistory");
  /**
   * Daily, at the rate in force each day: £80,000 fixed at 4.6% (£1,855.12),
   * £12,500 at 4.1% then 3.6% from 1 August (£242.60), £65,000 at 4.35% then
   * 4.0% from 15 June (£1,338.74); by hand £3,436.46, the 1p is rounding per month.
   */
  assert.equal(
    result.reply,
    "Your accounts were paid £3,436.47 in interest over the last 6 whole months, May 2026 to October 2026. Each month is shown below.",
  );
  const bars = barsOf(result.toolResult?.chart);
  assert.deepEqual(
    bars.map((bar) => bar.label),
    ["May", "Jun", "Jul", "Aug", "Sept", "Oct"], // en-GB writes "Sept",
  );
  const rowValues = new Set(result.toolResult?.rows.map((row) => row.value));
  assert.ok(bars.every((bar) => rowValues.has(bar.display)));
  assert.ok((await groundingVerifier.check(result.reply, result)).passed);
});

test("the access chart: what can be withdrawn today, then each date, soonest first", async () => {
  const result = await runAgent(
    CUSTOMER_QUESTIONS.accessTimeline,
    { customerId: "customer-001" },
    balance,
    { asOf },
  );
  assert.equal(result.toolCalled, "getAccessTimeline");
  assert.match(result.reply, /^£12,500\.00 of your £157,500\.00 can be withdrawn today/);
  assert.match(result.reply, /counts its notice from today/);
  assert.deepEqual(
    barsOf(result.toolResult?.chart).map((bar) => [bar.label, bar.display]),
    [
      ["Today", "£12,500.00"],
      ["2 Feb 2027", "£65,000.00"],
      ["15 Mar 2027", "£80,000.00"],
    ],
  );
  assert.ok(
    result.toolResult?.rows.some((row) => row.value === "£80,000.00: 15 March 2027, at maturity"),
  );
  assert.ok((await groundingVerifier.check(result.reply, result)).passed);
});

test("neither chart projects interest or suggests where money should go", async () => {
  for (const question of [CUSTOMER_QUESTIONS.interestHistory, CUSTOMER_QUESTIONS.accessTimeline]) {
    const result = await runAgent(question, { customerId: "customer-006" }, balance, { asOf });
    const text = `${result.reply} ${JSON.stringify(result.toolResult)}`;
    assert.doesNotMatch(text, /\b(will earn|projected|forecast|should|switch|move your)\b/i);
  }
});

test("the balance answer offers both charts, so the customer picks one", async () => {
  const result = await runAgent("What is my balance?", { customerId: "customer-001" }, balance);
  const prompts = result.hints.map((hint) => hint.prompt);
  assert.ok(prompts.includes(CUSTOMER_QUESTIONS.interestHistory));
  assert.ok(prompts.includes(CUSTOMER_QUESTIONS.accessTimeline));
  assert.equal(result.toolResult?.chart, undefined);
});

test("a chart tool outside the balance intent is denied by tool authority", async () => {
  const result = await runAgent(
    CUSTOMER_QUESTIONS.interestHistory,
    { customerId: "customer-001" },
    balance,
    {
      asOf,
      toolAuthorityEvaluator: (_intent, tool) => ({
        allowed: tool !== "getInterestHistory",
        reason: "test denial",
        requiresReviewerApproval: false,
      }),
    },
  );
  assert.equal(result.toolResult?.title, "Policy decision");
  assert.equal(result.toolResult?.chart, undefined);
});
