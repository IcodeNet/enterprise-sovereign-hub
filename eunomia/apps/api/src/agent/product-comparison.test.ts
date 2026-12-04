import assert from "node:assert/strict";
import test from "node:test";
import { comparisonBasis, namedProductKinds, runAgent } from "./eunomia-agent.js";
import { groundingVerifier } from "../verify/live-grounding.js";

test("a products question is a comparison only when it asks for one; 'my' points it at the customer's savings", () => {
  assert.equal(comparisonBasis("What savings products are available?"), null);
  assert.equal(comparisonBasis("How do these products compare?"), "leading");
  assert.equal(comparisonBasis("Compare the fixed and notice savers"), "leading");
  assert.equal(
    comparisonBasis("How do my savings compare with the platform's products?"),
    "holdings",
  );
  assert.equal(comparisonBasis("how does mine stack up?"), "holdings");
  // The customer's own rate is only on the holdings comparison (routing eval, 2026-11-06).
  assert.equal(
    comparisonBasis("What rate am I earning on my Northfield Bank fixed term?"),
    "holdings",
  );
  assert.equal(comparisonBasis("What's the best rate available right now?"), null);
});

const products = { intent: "products", classifier: "rule" } as const;

test("the holdings comparison lists every account with its own rate, says it is not advice, and is grounded", async () => {
  const result = await runAgent(
    "How do my savings compare with the platform's products?",
    { customerId: "customer-001" },
    products,
  );
  assert.equal(result.toolCalled, "compareProducts");
  assert.match(result.reply, /not a recommendation/);
  // The advice line covers everything shown, not only the reply: table, chart and rows too.
  assert.doesNotMatch(
    `${result.reply} ${JSON.stringify(result.toolResult)}`,
    /\b(switch|move|moved|moving|should|best for you)\b/i,
  );
  const yours = (result.toolResult?.rows ?? []).filter((row) => row.label.startsWith("Yours:"));
  assert.equal(yours.length, 3);
  assert.equal(yours[0]?.value, "3.6%");
  assert.ok((await groundingVerifier.check(result.reply, result)).passed);
});

test("asked on its own, the comparison gives the highest rate in each type, with the measure stated", async () => {
  const result = await runAgent(
    "How do these products compare?",
    { customerId: "customer-001" },
    products,
  );
  assert.equal(result.toolResult?.title, "Highest rate in each type");
  assert.deepEqual(
    result.toolResult?.rows.map((row) => row.label),
    ["Easy access", "Notice", "Fixed term", "Cash ISA"],
  );
});

test("the holdings comparison is side by side, looks back six months in two series, and is grounded", async () => {
  const result = await runAgent(
    "How do my savings compare with the platform's products?",
    { customerId: "customer-001" },
    products,
    { asOf: "2026-11-04" },
  );
  /**
   * By hand: the easy-access account earned 0.5% less for 92 days (£15.75) and
   * the notice account 0.35% less from 13 September, when 90 days' notice from
   * the 15 June cut would have run (49 days, £30.54): £3,436.47 + £46.29.
   */
  assert.match(result.reply, /earned £3,436\.47/);
  assert.match(result.reply, /would have earned £3,482\.76/);

  const table = result.toolResult?.table;
  assert.deepEqual(table?.columns, ["Your account", "Listed by a bank, same type"]);
  assert.deepEqual(
    table?.rows.map((row) => row.label),
    ["Easy access", "Fixed term", "Notice"],
  );
  assert.match(table?.rows[0]?.cells[1] ?? "", /from 1 August 2026/);

  const chart = result.toolResult?.chart;
  assert.equal(chart?.kind, "groupedBars");
  if (chart?.kind === "groupedBars") {
    assert.equal(chart.categories.length, 6);
    assert.deepEqual(
      chart.series.map((series) => series.name),
      ["Your accounts", "Same money in the best listed product"],
    );
    // The six-month totals the reply quotes are rows (evidence); the monthly bars are read out by the chart's summary.
    const rowValues = result.toolResult?.rows.map((row) => row.value) ?? [];
    assert.ok(rowValues.includes("£3,436.47") && rowValues.includes("£3,482.76"));
  }
  assert.ok((await groundingVerifier.check(result.reply, result)).passed);
});

test("'how do these compare?' right after a balance answer compares the customer's own accounts", async () => {
  const afterBalance = await runAgent(
    "How do these products compare?",
    { customerId: "customer-001" },
    products,
    { asOf: "2026-11-04", previousIntent: "balance" },
  );
  assert.equal(
    afterBalance.toolResult?.title,
    "Your savings and products banks list on the platform",
  );
  const onItsOwn = await runAgent(
    "How do these products compare?",
    { customerId: "customer-001" },
    products,
    { asOf: "2026-11-04", previousIntent: "products" },
  );
  assert.equal(onItsOwn.toolResult?.title, "Highest rate in each type");
});

/** The labels of the product list a question gets. */
const names = async (message: string) =>
  (await runAgent(message, { customerId: "customer-001" }, products)).toolResult?.rows.map(
    (r) => r.label,
  );

test("a products question that names a kind lists only that kind; none named lists all four", async () => {
  assert.deepEqual(namedProductKinds("Show me only easy access products"), ["instant"]);
  assert.deepEqual(namedProductKinds("What fixed rate bonds do you offer?"), ["fixed"]);
  assert.deepEqual(namedProductKinds("What savings products can I open?"), []);
  /**
   * The Cash ISA is instant access too, so it is listed with the easy access
   * saver. Each product names the bank that lists it (owner correction
   * 2026-11-06); Harborview's Cash ISA is closed to new money, so it is not
   * offered.
   */
  assert.deepEqual(await names("Show me only easy access products"), [
    "Northfield Bank · Easy Access Saver",
    "Northfield Bank · Cash ISA Saver",
  ]);
  assert.deepEqual(await names("I'd like to browse what notice accounts you offer"), [
    "Harborview Savings · 90-Day Notice Saver",
  ]);
  assert.equal((await names("What savings products can I open right now?"))?.length, 4);
});

test("a listed product carries its bank's terms; the comparison only counts what a bank would take", async () => {
  const listed = await runAgent(
    "What savings products are available?",
    { customerId: "customer-001" },
    products,
  );
  assert.match(listed.reply, /each bank sets its own rate and deposit limits/);
  assert.ok(
    listed.toolResult?.rows.some(
      (row) =>
        row.label === "Harborview Savings · 90-Day Notice Saver" &&
        row.value === "4.35% (90 days' notice, £5,000.00 to £500,000.00)",
    ),
  );
  // Never the platform's own product or rate.
  assert.doesNotMatch(JSON.stringify(listed), /platform's (?:product|rate)/i);
});

test("a follow-up keeps the kind of answer it continues: a correction after my own rate is still my own rates", async () => {
  const corrected = await runAgent(
    "sorry, I meant Harborview",
    { customerId: "customer-001" },
    products,
    {
      previousIntent: "products",
      previousMessage: "What rate am I getting on my Northfield Bank account?",
    },
  );
  assert.equal(corrected.toolCalled, "compareProducts");
  assert.ok(
    corrected.toolResult?.rows.some(
      (row) => row.label.includes("Harborview Savings") && row.value === "4%",
    ),
  );
  // Not a follow-up: the question stands on its own.
  const fresh = await runAgent(
    "What savings products are available?",
    { customerId: "customer-001" },
    products,
    {
      previousIntent: "products",
      previousMessage: "What rate am I getting on my Northfield Bank account?",
    },
  );
  assert.equal(fresh.toolCalled, "getAvailableProducts");
});
