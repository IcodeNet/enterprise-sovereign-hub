/**
 * E06 gateway inventory (docs/industrialisation/17-e06-gateway-inventory.md):
 * tests that pin how a tool call behaves today, so the hardening PRs that
 * follow change it on purpose and visibly. Nothing here changes behaviour.
 * Where today's behaviour is a gap, the test says so and names the PR in
 * the inventory's section 5 that would change it; that PR updates the test.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  eunomiaTools,
  getAccountDetails,
  searchFaq,
  setToolCallObserver,
  TOOL_TIME_LIMIT_MS,
  ToolContractError,
  ToolTimeoutError,
  type ToolCallObserver,
} from "./eunomia-tools.js";
import { mockStore, type SavingsStore } from "./mock-store.js";

/** A value shaped like a secret, so a test can prove it never reaches an error message. */
const SECRET_LIKE = "sk-live-0123456789abcdef0123456789abcdef";

/** A data source that never answers. */
const never = () => new Promise<SavingsStore>(() => undefined);

/** How many timers the process holds right now. */
const activeTimers = () =>
  process.getActiveResourcesInfo().filter((resource) => resource === "Timeout").length;

/** A data source that answers at once, with the sample data. */
const quick = async (): Promise<SavingsStore> => mockStore;

test("the tool registry is exactly these eight names, held in an object that is not frozen at run time", () => {
  assert.deepEqual(Object.keys(eunomiaTools).sort(), [
    "compareProducts",
    "getAccessTimeline",
    "getAccountDetails",
    "getAvailableProducts",
    "getFscsCoverage",
    "getInterestHistory",
    "getPortfolioOptimisation",
    "searchFaq",
  ]);
  // Frozen by `as const` only at compile time: pin that the object itself is not frozen.
  // A runtime-frozen registry is part of inventory PR 1 (deny unknown tools at one gate).
  assert.equal(Object.isFrozen(eunomiaTools), false);
});

test("GAP (inventory PR 2): extra input fields are dropped silently, not refused", async () => {
  /**
   * Zod objects strip unknown keys by default. So an input that names another
   * customer is not refused; the field is ignored and the signed-in
   * customer's data is read. Safe today (the customer always comes from the
   * sign-in, never the input), but a strict gateway would refuse the call.
   */
  const asked = await getAccountDetails.execute({ customerId: "customer-002" } as never, {
    customerId: "customer-001",
  });
  const own = await getAccountDetails.execute({}, { customerId: "customer-001" });
  assert.deepEqual(asked, own);
});

test("an input error names the field and the check that failed, never the value sent", async () => {
  const query = `${SECRET_LIKE} `.repeat(20); // over the 300-character limit
  await assert.rejects(
    searchFaq.execute({ query, limit: 3 }, { customerId: "customer-001" }),
    (error: unknown) => {
      assert.ok(error instanceof ToolContractError);
      assert.equal(error.tool, "searchFaq");
      assert.equal(error.side, "input");
      assert.deepEqual(error.issues, [{ path: "query", code: "too_big" }]);
      assert.equal(error.message, "searchFaq input broke its schema: query too_big");
      assert.doesNotMatch(JSON.stringify({ ...error, message: error.message }), /sk-live/);
      return true;
    },
  );
});

test("an output error names the field and the check that failed, never the value returned", async () => {
  await assert.rejects(
    searchFaq.execute(
      { query: "protection", limit: 1 },
      {
        customerId: "customer-001",
        // A turn's own FAQ search that returns a number where text belongs.
        faqSearch: () => [{ faqId: "f1", title: SECRET_LIKE, excerpt: 42 as unknown as string }],
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof ToolContractError);
      assert.equal(error.side, "output");
      assert.deepEqual(error.issues, [{ path: "0.excerpt", code: "invalid_type" }]);
      assert.doesNotMatch(error.message, /sk-live/);
      return true;
    },
  );
});

test("the observer sees every call, with the input as sent (before its check), even one that is refused", async () => {
  const seen: Array<{ tool: string; source: string; input: unknown; outcome: string }> = [];
  const observer: ToolCallObserver = {
    async around(call, run) {
      try {
        const output = await run();
        seen.push({ ...call, outcome: "ok" });
        return output;
      } catch (error) {
        seen.push({ ...call, outcome: error instanceof ToolContractError ? error.side : "error" });
        throw error;
      }
    },
  };
  setToolCallObserver(observer);
  try {
    await getAccountDetails.execute({}, { customerId: "customer-001" });
    await assert.rejects(
      searchFaq.execute({ query: "x", limit: 3 }, { customerId: "customer-001" }),
    );
  } finally {
    setToolCallObserver(null);
  }
  assert.deepEqual(seen, [
    { tool: "getAccountDetails", source: "Account records", input: {}, outcome: "ok" },
    {
      tool: "searchFaq",
      source: "Approved FAQ passages",
      input: { query: "x", limit: 3 },
      outcome: "input",
    },
  ]);
});

test("inventory PR 3 (fixed): a tool has a time limit of its own; a data source that never answers fails the call as ToolTimeoutError", async (t) => {
  /**
   * Before PR 3 the only limits were outside the tool (the 5-second limit on
   * each signed platform request and the 20-second turn deadline), so a tool
   * reading a slow in-process source waited as long as the source did. Now
   * every call is held to TOOL_TIME_LIMIT_MS. The clock is mocked, so the
   * test does not wait 8 real seconds.
   */
  assert.equal(TOOL_TIME_LIMIT_MS, 8_000);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const call = getAccountDetails.execute({}, { customerId: "customer-001", savings: never });
  let outcome = "still waiting";
  const settled = call.then(
    () => {
      outcome = "answered";
    },
    (error: unknown) => {
      outcome = "failed";
      return error;
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(TOOL_TIME_LIMIT_MS - 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(outcome, "still waiting", "not before the limit");
  t.mock.timers.tick(1);
  const error = await settled;
  assert.equal(outcome, "failed");
  assert.ok(error instanceof ToolTimeoutError);
  // A plain outage, not a contract error: the chat pipeline retries it once, then tool_unavailable.
  assert.ok(!(error instanceof ToolContractError));
  assert.equal(error.tool, "getAccountDetails");
  assert.equal(error.limitMs, TOOL_TIME_LIMIT_MS);
  assert.equal(error.message, "getAccountDetails gave no answer within 8000 ms");
});

test("a timed-out call reaches the observer as an error, like any other failed call", async (t) => {
  const seen: string[] = [];
  setToolCallObserver({
    async around(call, run) {
      try {
        return await run();
      } catch (error) {
        seen.push(`${call.tool}: ${error instanceof ToolTimeoutError ? "timeout" : "error"}`);
        throw error;
      }
    },
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const call = getAccountDetails.execute({}, { customerId: "customer-001", savings: never });
    const settled = call.catch((error: unknown) => error);
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(TOOL_TIME_LIMIT_MS);
    assert.ok((await settled) instanceof ToolTimeoutError);
  } finally {
    setToolCallObserver(null);
  }
  assert.deepEqual(seen, ["getAccountDetails: timeout"]);
});

test("a call that answers within the limit, or fails, is unchanged and leaves no timer behind", async () => {
  /**
   * Real timers here: an 8-second timer left running after the call would
   * show up as an extra active "Timeout" in the process.
   */
  const before = activeTimers();
  const viaSource = await getAccountDetails.execute(
    {},
    { customerId: "customer-001", savings: quick },
  );
  const direct = await getAccountDetails.execute({}, { customerId: "customer-001" });
  assert.deepEqual(viaSource, direct);
  await assert.rejects(
    getAccountDetails.execute(
      {},
      {
        customerId: "customer-001",
        savings: async () => {
          throw new Error("down");
        },
      },
    ),
  );
  assert.equal(activeTimers(), before);
});

test("a data source that throws passes its error through unchanged: the tool neither retries nor wraps it", async () => {
  let reads = 0;
  const failing = async (): Promise<SavingsStore> => {
    reads += 1;
    throw new Error("platform unreachable");
  };
  await assert.rejects(
    getAccountDetails.execute({}, { customerId: "customer-001", savings: failing }),
    (error: unknown) =>
      error instanceof Error &&
      !(error instanceof ToolContractError) &&
      error.message === "platform unreachable",
  );
  // The single retry lives in the chat pipeline's run-tool step, not here.
  assert.equal(reads, 1);
});
