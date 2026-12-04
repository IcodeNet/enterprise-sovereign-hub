import test from "node:test";
import assert from "node:assert/strict";
import {
  compareProducts,
  getAccessTimeline,
  getAccountDetails,
  getFscsCoverage,
  getInterestHistory,
  getPortfolioOptimisation,
  eunomiaTools,
  searchFaq,
  ToolContractError,
  wholeMonthsBefore,
} from "./eunomia-tools.js";
import { coHolderTotalProblems, mockStore, savingsStore } from "./mock-store.js";

test("getAccountDetails is customer scoped", async () => {
  const customerOne = await getAccountDetails.execute({}, { customerId: "customer-001" });
  const customerTwo = await getAccountDetails.execute({}, { customerId: "customer-002" });

  assert.equal(customerOne.length, 3);
  assert.equal(customerTwo.length, 1);
  assert.notDeepEqual(customerOne, customerTwo);
});

test("getAccountDetails gives each account's own rate, access and maturity", async () => {
  const accounts = await getAccountDetails.execute({}, { customerId: "customer-001" });
  assert.deepEqual(
    accounts.map((a) => [a.productName, a.annualRatePercent, a.access, a.noticeDays, a.maturesOn]),
    [
      // The account's own rate, cut on 1 August 2026; the product still pays 4.1%.
      ["Easy Access Saver", 3.6, "instant", null, null],
      ["One-Year Fixed Saver", 4.6, "fixed", null, "2027-03-15"],
      ["90-Day Notice Saver", 4, "notice", 90, null],
    ],
  );
});

test("getFscsCoverage derives values from server-side store", async () => {
  const coverage = await getFscsCoverage.execute({}, { customerId: "customer-001" });

  assert.equal(coverage.schemeVersion, "fscs-2026.1");
  assert.equal(coverage.eligible.minorUnits, 15_750_000);
  assert.equal(coverage.covered.minorUnits, 15_750_000);
  assert.equal(coverage.uncovered.minorUnits, 0);
  assert.equal(coverage.byBankGroup.length, 2);
});

test("getFscsCoverage returns the limit it applied, taken from the protection rule", async () => {
  const coverage = await getFscsCoverage.execute({}, { customerId: "customer-001" });
  assert.equal(coverage.limit.minorUnits, mockStore.currentProtectionRule().limitMinorUnits);
});

test("getPortfolioOptimisation requires consent + risk and projects monthly interest", async () => {
  const optimisation = await getPortfolioOptimisation.execute(
    { customerConsented: true, riskProfile: "balanced", includeIsa: true },
    { customerId: "customer-001" },
  );

  assert.equal(optimisation.riskProfile, "balanced");
  assert.equal(optimisation.includeIsa, true);
  assert.equal(optimisation.totalInvestableMinorUnits, 15_750_000);
  assert.ok(optimisation.projectedMonthlyInterestMinorUnits > 0);
  assert.ok(optimisation.allocations.length > 0);
  assert.match(optimisation.constraints.join("\n"), /Customer consent and risk profile/);
});

test("joint accounts appear for both holders and are protected at each holder's share", async () => {
  const sam = await getAccountDetails.execute({}, { customerId: "customer-004" });
  const jordan = await getAccountDetails.execute({}, { customerId: "customer-005" });

  const samJoint = sam.find((a) => a.accountId === "acc-5001");
  assert.equal(samJoint?.ownership, "joint");
  assert.equal(jordan.find((a) => a.accountId === "acc-5001")?.ownership, "joint");

  const coverage = await getFscsCoverage.execute({}, { customerId: "customer-004" });
  assert.equal(coverage.eligible.minorUnits, 3_000_000 + 1_000_000);
});

test("ISA flag distinguishes customers with and without an ISA", async () => {
  const withIsa = await getAccountDetails.execute({}, { customerId: "customer-003" });
  const withoutIsa = await getAccountDetails.execute({}, { customerId: "customer-004" });

  assert.ok(withIsa.some((a) => a.isa));
  assert.ok(!withoutIsa.some((a) => a.isa));
});

test("a customer over the protection limit at one bank has an uncovered amount", async () => {
  const coverage = await getFscsCoverage.execute({}, { customerId: "customer-006" });

  assert.equal(coverage.eligible.minorUnits, 15_500_000);
  assert.equal(coverage.covered.minorUnits, 12_000_000 + 500_000);
  assert.equal(coverage.uncovered.minorUnits, 3_000_000);
});

test("getFscsCoverage returns the joint-account rule as data: the limit applies per eligible holder", async () => {
  const coverage = await getFscsCoverage.execute({}, { customerId: "customer-001" });
  assert.equal(coverage.jointAccounts.basis, "per_eligible_holder");
  assert.equal(
    coverage.jointAccounts.limitPerHolder.minorUnits,
    mockStore.currentProtectionRule().limitMinorUnits,
  );
});

test("getFscsCoverage reports protected and above-limit amounts for each banking group", async () => {
  const coverage = await getFscsCoverage.execute({}, { customerId: "customer-006" });
  assert.deepEqual(coverage.byBankGroup, [
    {
      bankGroup: "northfield-bank",
      minorUnits: 15_000_000,
      heldMinorUnits: 15_000_000,
      protectedMinorUnits: 12_000_000,
      aboveLimitMinorUnits: 3_000_000,
    },
    {
      bankGroup: "harborview-savings",
      minorUnits: 500_000,
      heldMinorUnits: 500_000,
      protectedMinorUnits: 500_000,
      aboveLimitMinorUnits: 0,
    },
  ]);
});

test("getFscsCoverage dates the limit and returns the previous one, so 'current' and 'before' come from data", async () => {
  const coverage = await getFscsCoverage.execute({}, { customerId: "customer-001" });
  assert.equal(coverage.limitEffectiveFrom, "2025-12-01");
  assert.deepEqual(coverage.previousLimit, {
    currency: "GBP",
    minorUnits: 8_500_000,
    until: "2025-11-30",
  });
});

test("getFscsCoverage counts a joint balance at the customer's share, and reports the full total and the split", async () => {
  const coverage = await getFscsCoverage.execute({}, { customerId: "customer-004" });
  assert.equal(coverage.totalHeld.minorUnits, 7_000_000);
  assert.equal(coverage.eligible.minorUnits, 4_000_000);
  assert.deepEqual(coverage.jointAccounts.accounts, [
    {
      accountId: "acc-5001",
      bankGroup: "northfield-bank",
      productName: "Easy Access Saver",
      balanceMinorUnits: 6_000_000,
      yourShareMinorUnits: 3_000_000,
      otherHoldersShareMinorUnits: 3_000_000,
      otherHoldersWithinLimit: true,
    },
  ]);
});

test("compareProducts 'leading' gives the highest-rate platform product of each type", async () => {
  const result = await compareProducts.execute(
    { basis: "leading" },
    { customerId: "customer-001" },
  );
  assert.deepEqual(
    result.leading.map((p) => [p.type, p.name, p.annualRatePercent]),
    [
      ["easy_access", "Easy Access Saver", 4.1],
      ["notice", "90-Day Notice Saver", 4.35],
      ["fixed_term", "One-Year Fixed Saver", 4.6],
      ["cash_isa", "Cash ISA Saver", 4.2],
    ],
  );
  assert.deepEqual(result.holdings, []);
});

test("compareProducts 'holdings' puts each account, at its own rate, next to the same type", async () => {
  const result = await compareProducts.execute(
    { basis: "holdings" },
    { customerId: "customer-001" },
  );
  const easy = result.holdings.find((h) => h.accountId === "acc-1001");
  assert.equal(easy?.annualRatePercent, 3.6); // the rate it was opened on, not today's 4.1%
  assert.deepEqual(
    easy?.listedProducts.map((p) => p.name),
    ["Easy Access Saver"],
  );
  const fixed = result.holdings.find((h) => h.accountId === "acc-1002");
  assert.equal(fixed?.annualRatePercent, 4.6); // no own rate: pays the product's rate
  assert.ok(result.holdings.every((h) => h.listedProducts.every((p) => p.type === h.type)));
});

test("compareProducts 'holdings' only ever reads the signed-in customer's accounts", async () => {
  const result = await compareProducts.execute(
    { basis: "holdings" },
    { customerId: "customer-002" },
  );
  assert.deepEqual(
    result.holdings.map((h) => h.accountId),
    mockStore.getAccountsForCustomer("customer-002").map((a) => a.accountId),
  );
});

test("the last whole months before a date, oldest first, across a year end", () => {
  assert.deepEqual(wholeMonthsBefore("2026-11-04", 6), [
    "2026-05",
    "2026-06",
    "2026-07",
    "2026-08",
    "2026-09",
    "2026-10",
  ]);
  assert.deepEqual(wholeMonthsBefore("2027-02-01", 3), ["2026-11", "2026-12", "2027-01"]);
});

test("getInterestHistory: daily interest at the rate in force, for each whole month an account was open", async () => {
  const history = await getInterestHistory.execute(
    { asOf: "2026-11-04", months: 6 },
    { customerId: "customer-006" },
  );
  /**
   * Daily interest (the savings engine): £90,000 at 4.1% earns 1,010.96p a
   * day and £60,000 at 4.6% (the fixed rate on the day it opened) 756.16p, so
   * a 31-day month is 31,340p + 23,441p = 54,781p and June (30 days) less.
   * The notice account (£5,000 at 4.35%) opened on 3 August, so its first
   * whole month is September: 30,329p + 22,685p + 1,788p = 54,802p.
   */
  assert.deepEqual(
    history.months.map((m) => [m.month, m.totalMinorUnits]),
    [
      ["2026-05", 54_781],
      ["2026-06", 53_014],
      ["2026-07", 54_781],
      ["2026-08", 54_781],
      ["2026-09", 54_802],
      ["2026-10", 56_628],
    ],
  );
  assert.equal(
    history.totalMinorUnits,
    history.months.reduce((sum, m) => sum + m.totalMinorUnits, 0),
  );
});

test("getInterestHistory: a fixed term stops paying after it matures", async () => {
  const history = await getInterestHistory.execute(
    { asOf: "2027-06-10", months: 6 },
    { customerId: "customer-001" },
  );
  const fixedMonths = history.months
    .filter((m) => m.byAccount.some((a) => a.accountId === "acc-1002"))
    .map((m) => m.month);
  assert.deepEqual(fixedMonths, ["2026-12", "2027-01", "2027-02"]); // matures 15 March 2027
});

test("getInterestHistory only ever reads the signed-in customer's accounts", async () => {
  const history = await getInterestHistory.execute(
    { asOf: "2026-11-04", months: 6 },
    { customerId: "customer-002" },
  );
  const own = new Set(mockStore.getAccountsForCustomer("customer-002").map((a) => a.accountId));
  assert.ok(history.months.every((m) => m.byAccount.every((a) => own.has(a.accountId))));
  assert.deepEqual(
    [...own],
    history.accounts.map((a) => a.accountId),
  );
});

test("getAccessTimeline: instant now, notice after its days, fixed at maturity, soonest first", async () => {
  const timeline = await getAccessTimeline.execute(
    { asOf: "2026-11-04" },
    { customerId: "customer-001" },
  );
  assert.deepEqual(
    timeline.map((a) => [a.accountId, a.availableOn]),
    [
      ["acc-1001", "2026-11-04"],
      ["acc-2001", "2027-02-02"], // 90 days' notice given today
      ["acc-1002", "2027-03-15"], // the one-year fixed term opened 15 March 2026
    ],
  );
  const after = await getAccessTimeline.execute(
    { asOf: "2027-06-10" },
    { customerId: "customer-001" },
  );
  assert.equal(after.find((a) => a.accountId === "acc-1002")?.availableOn, "2027-06-10");
});

test("chart tools reject a date that is not an ISO date", () => {
  assert.equal(getAccessTimeline.input.safeParse({ asOf: "4 Nov 2026" }).success, false);
});

test("every tool checks its input at run time and names where it broke", async () => {
  await assert.rejects(
    getInterestHistory.execute({ asOf: "2026-11-04", months: 40 }, { customerId: "customer-001" }),
    (error: unknown) =>
      error instanceof ToolContractError &&
      error.tool === "getInterestHistory" &&
      error.side === "input" &&
      error.issues[0]?.path === "months",
  );
});

test("a data source returning the wrong shape is refused, not passed on", async () => {
  const real = mockStore.getAccountsForCustomer;
  mockStore.getAccountsForCustomer = (id) => real(id).map((a) => ({ ...a, balanceMinorUnits: -5 }));
  try {
    await assert.rejects(
      getAccountDetails.execute({}, { customerId: "customer-001" }),
      (error: unknown) =>
        error instanceof ToolContractError &&
        error.side === "output" &&
        error.issues.every((issue) => issue.code === "too_small"),
    );
  } finally {
    mockStore.getAccountsForCustomer = real;
  }
});

test("every tool in the registry carries its own name, for the error and the trace", () => {
  for (const [name, tool] of Object.entries(eunomiaTools)) assert.equal(tool.name, name);
});

test("every rate history ends on today's rate, so the chart and the comparison agree", () => {
  for (const product of mockStore.listProducts()) {
    assert.equal(
      product.rateHistory.at(-1)?.ratePercent,
      product.annualRatePercent,
      product.productId,
    );
  }
  for (const customerId of ["customer-001", "customer-003", "customer-004", "customer-006"]) {
    for (const account of mockStore.getAccountsForCustomer(customerId)) {
      const product = mockStore.getProduct(account.productId);
      const today = account.annualRatePercent ?? product?.annualRatePercent;
      const history = mockStore.rateHistoryForAccount(account.accountId);
      if (product?.access === "fixed") continue; // a fixed term keeps its opening rate, checked below
      assert.equal(history.at(-1)?.ratePercent, today, account.accountId);
    }
  }
  // A fixed term opened on 15 March 2026 keeps the 4.6% the product paid that day.
  assert.deepEqual(mockStore.rateHistoryForAccount("acc-1002"), [
    { from: "2026-03-15", ratePercent: 4.6 },
  ]);
});

test("compareProducts 'holdings' looks back six months, moving only when a real move was possible", async () => {
  const result = await compareProducts.execute(
    { basis: "holdings", asOf: "2026-11-04" },
    { customerId: "customer-001" },
  );
  const of = (id: string) => result.holdings.find((h) => h.accountId === id)?.hindsight;

  // Instant access, cut 4.1% -> 3.6% on 1 August: the move is possible that day.
  const easy = of("acc-1001");
  assert.equal(easy?.betterFrom, "2026-08-01");
  assert.equal(easy?.movedOn, "2026-08-01");
  // August by hand: £12,500 at 3.6% is 123.29p a day (3,822p); at 4.1%, 140.41p (4,353p).
  const august = easy?.months.find((m) => m.month === "2026-08");
  assert.deepEqual([august?.actualMinor, august?.alternativeMinor], [3_822, 4_353]);

  // Notice, cut on 15 June: 90 days' notice, so the money arrives on 13 September.
  assert.equal(of("acc-2001")?.movedOn, "2026-09-13");

  // Fixed at 4.6% until March 2027, the same as the platform's fixed rate: nothing to move to.
  const fixed = of("acc-1002");
  assert.equal(fixed?.betterFrom, null);
  assert.equal(fixed?.alternativeTotalMinor, fixed?.actualTotalMinor);
});

test("compareProducts gives no look back without a date", async () => {
  const result = await compareProducts.execute(
    { basis: "holdings" },
    { customerId: "customer-001" },
  );
  assert.ok(result.holdings.every((h) => h.hindsight === null));
});

/**
 * A question word shared with a passage's title ("what") is not a match: the
 * withdrawal question returned the depositor-protection passage beside the
 * notice one (seen in the video review, 4 Nov).
 */
test("searchFaq matches on the question's content words, not its question words", async () => {
  const ctx = { customerId: "customer-001" };
  const ids = async (query: string) =>
    (await searchFaq.execute({ query, limit: 2 }, ctx)).map((result) => result.faqId);
  assert.deepEqual(await ids("What are the withdrawal rules and notice periods?"), [
    "faq-notice-1",
  ]);
  assert.deepEqual(await ids("What happens when my fixed term matures?"), ["faq-maturity-1"]);
  assert.deepEqual(await ids("What is depositor protection?"), ["faq-fscs-1"]);
  assert.deepEqual(await ids("What would you say about this?"), []);
});

test("a turn's own savings data is read through the same rules: the platform sends facts, never answers (fix 6)", async () => {
  const product = mockStore.getProduct("notice-90")!;
  let reads = 0;
  const savings = async () => {
    reads += 1;
    return savingsStore({
      accounts: [
        {
          holderIds: ["customer-900"],
          bankGroup: product.bankGroup,
          accountId: "acc-9001",
          productId: product.productId,
          balanceMinorUnits: 15_000_000,
          currency: "GBP",
          openedOn: "2025-01-10",
        },
      ],
      products: [product],
      faqs: [],
    });
  };
  const ctx = { customerId: "customer-900", savings };
  const accounts = await getAccountDetails.execute({}, ctx);
  assert.deepEqual(
    accounts.map((a) => [a.accountId, a.productName, a.balance.minorUnits]),
    [["acc-9001", product.name, 15_000_000]],
  );
  // The protection rule is the core's: £150,000 at one bank is £120,000 protected.
  const coverage = await getFscsCoverage.execute({}, ctx);
  assert.equal(coverage.covered.minorUnits, 12_000_000);
  assert.equal(coverage.uncovered.minorUnits, 3_000_000);
  // The sample data is untouched, and the built-in passages are still the core's.
  assert.equal((await getAccountDetails.execute({}, { customerId: "customer-900" })).length, 0);
  const passages = await searchFaq.execute({ query: "FSCS protection", limit: 3 }, ctx);
  assert.ok(passages.length > 0);
  assert.equal(reads, 2, "one read per tool call; the passages need none");
});

test("a joint holder's own total at a bank comes from the platform and is never shown (owner, 2026-11-26)", async () => {
  const product = mockStore.getProduct("notice-90")!;
  // Anna and Ben hold £100,000 jointly; Ben's other savings at the same bank are only at the platform.
  const joint = {
    holderIds: ["anna", "ben"],
    bankGroup: product.bankGroup,
    accountId: "acc-joint",
    productId: product.productId,
    balanceMinorUnits: 10_000_000,
    currency: "GBP" as const,
    openedOn: "2025-01-10",
  };
  const coverageWith = async (benTotal: number) => {
    const store = savingsStore({
      accounts: [joint],
      products: [product],
      faqs: [],
      coHolderTotals: [{ holderId: "ben", bankGroup: product.bankGroup, minorUnits: benTotal }],
    });
    return getFscsCoverage.execute({}, { customerId: "anna", savings: async () => store });
  };
  // £50,000 joint share + £70,000 alone = £120,000: within the limit.
  const within = await coverageWith(12_000_000);
  assert.equal(within.jointAccounts.accounts[0]!.otherHoldersWithinLimit, true);
  // £50,000 + £80,000 = £130,000: over it.
  const over = await coverageWith(13_000_000);
  assert.equal(over.jointAccounts.accounts[0]!.otherHoldersWithinLimit, false);
  assert.doesNotMatch(
    JSON.stringify(over),
    /13000000|130,000/,
    "Ben's figure is never in the answer",
  );

  // A platform that leaves a co-holder out fails closed, never guesses.
  const missing = savingsStore({
    accounts: [joint],
    products: [product],
    faqs: [],
    coHolderTotals: [],
  });
  await assert.rejects(
    getFscsCoverage.execute({}, { customerId: "anna", savings: async () => missing }),
    /no co-holder total for ben at /,
  );
  assert.deepEqual(coHolderTotalProblems("anna", [joint], []), [
    `no co-holder total for ben at ${product.bankGroup}`,
  ]);
  assert.deepEqual(
    coHolderTotalProblems(
      "anna",
      [joint],
      [
        { holderId: "ben", bankGroup: product.bankGroup, minorUnits: 4_000_000 },
        { holderId: "ben", bankGroup: product.bankGroup, minorUnits: 4_000_000 },
      ],
    ),
    [
      `co-holder total for ben at ${product.bankGroup} twice`,
      `co-holder total for ben at ${product.bankGroup} is below their joint share`,
    ],
  );
});
