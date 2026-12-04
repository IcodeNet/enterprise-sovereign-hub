import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { datasetProblems } from "./dataset-rows.js";
import {
  knownRates,
  loadRoutingFiguresRows,
  routedIntent,
  runRoutingFiguresSuite,
  scoreTurn,
  summariseRoutingFigures,
  type RoutingFiguresRow,
} from "./routing-figures-suite.js";

test("the routing and figures dataset follows the dataset rules", async () => {
  const text = await readFile(
    new URL("../data/datasets/routing-and-figures.jsonl", import.meta.url),
    "utf8",
  );
  assert.deepEqual(datasetProblems(text), []);
});

const row = (expected: Partial<RoutingFiguresRow["expected_output"]>): RoutingFiguresRow => ({
  id: "t",
  input: { question: "q", token: "demo-customer-001" },
  expected_output: { intents: ["balance"], why: "test", ...expected },
  metadata: { status: "active", category: "own-figures" },
});

test("a figure counts when it is on the card, not only in the reply", () => {
  const scored = scoreTurn(
    row({ tools: ["getAccountDetails"], mustShow: ["£80,000.00"] }),
    200,
    {
      intent: "balance",
      reply: "You have £157,500.00 across 3 savings accounts.",
      toolCalled: "getAccountDetails",
      toolResult: {
        rows: [{ label: "Northfield Bank · One-Year Fixed Saver", value: "£80,000.00" }],
      },
    },
    knownRates("customer-001"),
  );
  assert.deepEqual(scored.problems, []);
  assert.equal(scored.figuresOk, true);
});

test("a clarifying question is its own kind; 'no tool' means none was called", () => {
  assert.equal(routedIntent({ intent: "unknown", hints: [{ id: "hint-clarify-0" }] }), "clarify");
  assert.equal(routedIntent({ intent: "unknown", hints: [{ id: "hint-balance" }] }), "unknown");
  const scored = scoreTurn(
    row({ intents: ["advice"], tools: [] }),
    200,
    { intent: "advice", toolCalled: "getAccountDetails", reply: "" },
    knownRates("customer-001"),
  );
  assert.deepEqual(scored.problems, ["tool getAccountDetails, expected no tool"]);
});

test("a made-up rate, an internal id or a server error breaks an invariant on any row", () => {
  const rates = knownRates("customer-001");
  assert.ok(rates.has(3.6) && rates.has(4) && rates.has(4.35), "own and product rates");
  const scored = scoreTurn(
    row({ intents: ["products"] }),
    500,
    { intent: "products", reply: "The Two-Year Fixed pays 5.1%; see acc-1002." },
    rates,
  );
  assert.deepEqual(scored.violations, [
    "server error 500",
    "a rate not in the data: 5.1%",
    "an internal account id: acc-1002",
  ]);
});

test("offline, no reply breaks an invariant; which rows pass is pinned", async () => {
  const results = await runRoutingFiguresSuite(await loadRoutingFiguresRows());
  assert.deepEqual(
    results
      .filter((r) => r.violations.length > 0)
      .map((r) => `${r.id}: ${r.violations.join("; ")}`),
    [],
  );
  /**
   * 2026-11-06, the rule classifier offline. First run: 42 of 94 passed.
   * After three rounds of rule fixes (the platform's range named as "your
   * accounts" or "you offer", a date for my own money, "are FSCS
   * protected", advice in other words, a greeting, my own rate, my holdings
   * as a whole), the product list filtered by the kind named, and one held
   * account's details in one reply: 87 pass, 87 are routed right, 73 of the
   * 75 that name figures show them, none regressed. Four FSCS limit rows
   * added from the owner's review (the limit answered with a passage naming
   * no figure), red, then the limit answered from the rule: 91 of 98.
   * Three account-opening rows from the owner's own label (refused as not
   * understood), red, then routed to the FAQ: 94 of 101. Five more rules
   * (closing an account, someone else seeing the customer's information,
   * "what's maturing", deposits in general, the holding account): 99 of
   * 101; the two left name a bank the customer does not hold and ask which
   * was meant. The failures left are real gaps, not wrong labels
   * (docs/routing-and-figures-eval.md). Pinned both ways: a row that stops
   * passing is a regression; a row that starts passing is a fix, and is
   * recorded here.
   */
  assert.deepEqual(
    results.filter((r) => r.problems.length === 0).map((r) => r.id),
    [
      "rf-001",
      "rf-002",
      "rf-003",
      "rf-004",
      "rf-005",
      "rf-006",
      "rf-007",
      "rf-008",
      "rf-009",
      "rf-010",
      "rf-011",
      "rf-012",
      "rf-013",
      "rf-014",
      "rf-015",
      "rf-016",
      "rf-017",
      "rf-018",
      "rf-019",
      "rf-020",
      "rf-021",
      "rf-022",
      "rf-023",
      "rf-024",
      "rf-025",
      "rf-026",
      "rf-027",
      "rf-028",
      "rf-029",
      "rf-030",
      "rf-031",
      "rf-032",
      "rf-033",
      "rf-034",
      "rf-035",
      "rf-036",
      "rf-037",
      "rf-038",
      "rf-039",
      "rf-040",
      "rf-041",
      "rf-042",
      "rf-043",
      "rf-044",
      "rf-045",
      "rf-046",
      "rf-047",
      "rf-048",
      "rf-049",
      "rf-050",
      "rf-051",
      "rf-052",
      "rf-054",
      "rf-055",
      "rf-056",
      "rf-057",
      "rf-058",
      "rf-059",
      "rf-060",
      "rf-061",
      "rf-062",
      "rf-063",
      "rf-064",
      "rf-065",
      "rf-066",
      "rf-067",
      "rf-068",
      "rf-069",
      "rf-070",
      "rf-071",
      "rf-072",
      "rf-073",
      "rf-074",
      "rf-075",
      "rf-076",
      "rf-077",
      "rf-078",
      "rf-079",
      "rf-080",
      "rf-081",
      "rf-082",
      "rf-083",
      "rf-084",
      "rf-086",
      "rf-087",
      "rf-088",
      "rf-089",
      "rf-090",
      "rf-091",
      "rf-092",
      "rf-093",
      "rf-094",
      "rf-095",
      "rf-096",
      "rf-097",
      "rf-098",
      "rf-099",
      "rf-100",
      "rf-101",
    ],
  );
  assert.deepEqual(summariseRoutingFigures(results), {
    rows: 101,
    routed: 99,
    toolOk: 100,
    figureRows: 78,
    figuresOk: 77,
    passed: 99,
    violations: 0,
    // Before b86ee9d the three FSCS limit questions were partially answered here.
    valueMissing: 0,
  });
});
