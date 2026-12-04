import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { MemoryGoalStore } from "../goals/goal-store.js";
import { buildApp } from "../server.js";
import { withTempDir } from "../shared/test-temp-dir.js";

const goal = {
  purpose: "house_deposit",
  targetMinorUnits: 3_000_000,
  targetDate: "2028-06-30",
  accessNeed: "within_3_months",
  riskProfile: "balanced",
  includeIsa: true,
  source: "stated",
  fromTraceId: "8f3a2b1c-0d4e-4f5a-9b6c-7d8e9f0a1b2c",
};

test("a customer sets, changes, reads and withdraws only their own goal", async () => {
  await withTempDir("eunomia-goal-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      // Its own store: never the developer's database, whatever the environment says.
      goalStore: new MemoryGoalStore(),
    });
    try {
      const call = (method: "GET" | "PUT" | "DELETE", token: string, payload?: object) =>
        app.inject({
          method,
          url: "/v1/goal",
          headers: { authorization: `Bearer ${token}` },
          ...(payload ? { payload } : {}),
        });
      assert.equal((await call("PUT", "demo-customer-001", goal)).statusCode, 200);
      assert.equal(
        (await call("PUT", "demo-customer-001", { ...goal, targetDate: "2027-06-30" })).statusCode,
        200,
      );
      const mine = (await call("GET", "demo-customer-001")).json() as {
        goal: { targetDate: string; version: number };
        history: Array<{ endedBy: string | null }>;
      };
      assert.deepEqual([mine.goal.targetDate, mine.goal.version], ["2027-06-30", 2]);
      assert.deepEqual(
        mine.history.map((g) => g.endedBy),
        ["changed", null],
      );

      const theirs = (await call("GET", "demo-customer-002")).json() as {
        goal: unknown;
        history: unknown[];
      };
      assert.deepEqual(theirs, { goal: null, history: [] });

      assert.equal(
        (await call("PUT", "demo-customer-001", { ...goal, riskProfile: "reckless" })).statusCode,
        400,
      );
      assert.equal(
        (await call("PUT", "demo-customer-001", { ...goal, targetDate: "2020-01-01" })).statusCode,
        400,
      );
      assert.equal(
        (await call("PUT", "demo-customer-001", { ...goal, targetMinorUnits: -5 })).statusCode,
        400,
      );
      // Stated on the card outside a turn: no trace, accepted. A confirmed
      // suggestion must name the turn that suggested it.
      const { fromTraceId: _unused, ...cardOnly } = goal;
      assert.equal((await call("PUT", "demo-customer-001", cardOnly)).statusCode, 200);
      assert.equal(
        (await call("PUT", "demo-customer-001", { ...cardOnly, source: "confirmed" })).statusCode,
        400,
      );

      assert.deepEqual((await call("DELETE", "demo-customer-001")).json(), { withdrawn: true });
      assert.equal(
        ((await call("GET", "demo-customer-001")).json() as { goal: unknown }).goal,
        null,
      );
      assert.equal((await app.inject({ method: "GET", url: "/v1/goal" })).statusCode, 401);
    } finally {
      await app.close();
    }
  });
});
