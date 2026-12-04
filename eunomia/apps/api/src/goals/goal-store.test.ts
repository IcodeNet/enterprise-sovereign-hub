import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { MemoryGoalStore, type GoalInput, type GoalStore } from "./goal-store.js";
import { PostgresGoalStore } from "./postgres-goal-store.js";

const house: GoalInput = {
  purpose: "house_deposit",
  targetMinorUnits: 3_000_000,
  targetDate: "2028-06-30",
  accessNeed: "within_3_months",
  riskProfile: "balanced",
  includeIsa: true,
  source: "stated",
  fromTraceId: "trace-1",
};

/** The same contract for every adapter: versions, one goal in force, withdrawal, deletion. */
async function contract(store: GoalStore) {
  const customer = `test-${randomUUID()}`;
  const other = `test-${randomUUID()}`;
  assert.equal(await store.current(customer), null);

  const first = await store.set(customer, house, "2026-11-04T10:00:00.000Z", randomUUID());
  assert.equal(first.version, 1);
  assert.equal(first.cardVersion, "goal/v1");
  await store.set(other, house, "2026-11-04T10:00:00.000Z", randomUUID());

  const sooner = await store.set(
    customer,
    { ...house, targetDate: "2027-06-30", note: "flat with alex@example.com" },
    "2026-12-01T09:00:00.000Z",
    randomUUID(),
  );
  assert.equal(sooner.version, 2);
  assert.doesNotMatch(sooner.note ?? "", /alex@example\.com/, "stored masked");
  assert.equal(sooner.fromTraceId, "trace-1");
  assert.equal((await store.current(customer))?.targetDate, "2027-06-30");

  const history = await store.history(customer);
  assert.deepEqual(
    history.map((g) => [g.version, g.endedBy, g.validTo]),
    [
      [1, "changed", "2026-12-01T09:00:00.000Z"],
      [2, null, null],
    ],
  );

  assert.equal(await store.withdraw(customer, "2026-12-02T09:00:00.000Z"), true);
  assert.equal(await store.current(customer), null);
  assert.equal(await store.withdraw(customer, "2026-12-03T09:00:00.000Z"), false);
  assert.equal((await store.history(customer)).at(-1)?.endedBy, "withdrawn");

  // Stated on the card outside a chat turn: no trace to point at.
  const { fromTraceId: _unused, ...cardOnly } = house;
  const fromCard = await store.set(customer, cardOnly, "2026-12-04T09:00:00.000Z", randomUUID());
  assert.equal(fromCard.fromTraceId, undefined);
  assert.equal((await store.current(customer))?.version, 3);

  assert.equal(await store.deleteCustomer(customer), 3);
  assert.deepEqual(await store.history(customer), []);
  assert.ok(await store.current(other), "another customer's goal is untouched");
  await store.deleteCustomer(other);
}

test("memory goal store keeps the contract", async () => {
  await contract(new MemoryGoalStore());
});

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
test(
  "Postgres goal store keeps the contract, and one goal in force survives two changes at once",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    try {
      const store = new PostgresGoalStore(pool);
      await store.migrate();
      await contract(store);
      const customer = `test-${randomUUID()}`;
      await Promise.all(
        [1, 2, 3].map((n) =>
          store.set(
            customer,
            { ...house, targetMinorUnits: n * 1_000_000 },
            new Date().toISOString(),
            randomUUID(),
          ),
        ),
      );
      const history = await store.history(customer);
      assert.deepEqual(
        history.map((g) => g.version),
        [1, 2, 3],
      );
      assert.equal(history.filter((g) => g.validTo === null).length, 1);
      await store.deleteCustomer(customer);
    } finally {
      await pool.end();
    }
  },
);

test("Postgres down at start-up: the table is created on a later call, not never", async () => {
  let up = false;
  const statements: string[] = [];
  const pool = {
    query: async (text: string) => {
      if (!up) throw new Error("connect ECONNREFUSED 127.0.0.1:5433");
      statements.push(text);
      return { rows: [], rowCount: 0 };
    },
  } as unknown as ConstructorParameters<typeof PostgresGoalStore>[0];
  const store = new PostgresGoalStore(pool);
  await assert.rejects(store.current("customer-001"), /ECONNREFUSED/);
  up = true;
  assert.equal(await store.current("customer-001"), null);
  assert.equal(statements.length, 2, "the migration ran once it could, then the read");
});
