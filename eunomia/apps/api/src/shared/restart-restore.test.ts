/**
 * E08 (persistent storage and audit integrity, issue #9) acceptance: "restart
 * and restore tests pass". With a database, what the API keeps must survive
 * the server restarting, and a copy restored from a backup must still be
 * whole: the customer's records are there, and the policy audit log still
 * verifies against an anchor taken before the backup.
 *
 * Runs only with EUNOMIA_DATABASE_URL set, inside schemas of its own, so it
 * never touches the real tables. Both schemas are dropped at the end, even
 * when an assertion fails; only a killed test process can leave one behind
 * (named restart_test_... or restore_test_..., safe to drop by hand).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { PostgresPolicyAuditStore } from "../policy-audit/postgres-policy-audit-store.js";
import { buildApp } from "../server.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;

/** A sample goal: £30,000 (in pence) for a house deposit by mid-2028. */
const goal = {
  purpose: "house_deposit",
  targetMinorUnits: 3_000_000,
  targetDate: "2028-06-30",
  accessNeed: "within_3_months",
  riskProfile: "balanced",
  includeIsa: true,
  source: "stated",
};

/** The database address, with every query running inside one schema. */
function urlForSchema(schema: string): string {
  const url = new URL(databaseUrl ?? "");
  url.searchParams.set("options", `-c search_path=${schema}`);
  return url.toString();
}

/** Builds the API against one schema, runs the body, and always closes it. */
async function withApp<T>(
  schema: string,
  run: (app: ReturnType<typeof buildApp>) => Promise<T>,
): Promise<T> {
  const saved = process.env.EUNOMIA_DATABASE_URL;
  process.env.EUNOMIA_DATABASE_URL = urlForSchema(schema);
  try {
    const app = buildApp({ logger: false });
    try {
      return await run(app);
    } finally {
      await app.close();
    }
  } finally {
    if (saved === undefined) delete process.env.EUNOMIA_DATABASE_URL;
    else process.env.EUNOMIA_DATABASE_URL = saved;
  }
}

const readGoal = (app: ReturnType<typeof buildApp>) =>
  app.inject({
    method: "GET",
    url: "/v1/goal",
    headers: { authorization: "Bearer demo-customer-001" },
  });

/** One policy audit entry; n keeps trace ids apart. */
const auditEntry = (n: number) =>
  ({
    traceId: `trace-${n}`,
    customerId: "customer-001",
    intent: "balance",
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    decision: "allow",
    outcome: "reply_served",
    incidentTaxonomy: "successful_controlled_operation",
    controlCategory: "action_policy",
    timestamp: "2026-11-06T10:00:00.000Z",
  }) as never;

test(
  "after a restart, and after a restore from a backup, the records are there and the audit log verifies",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const live = `restart_test_${randomUUID().replaceAll("-", "")}`;
    const restored = `restore_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Pool({ connectionString: databaseUrl });
    await admin.query(`create schema ${live}`);
    await admin.query(`create schema ${restored}`);
    const livePool = new pg.Pool({ connectionString: urlForSchema(live) });
    try {
      // 1. The first server keeps a goal and the audit log grows.
      await withApp(live, async (app) => {
        const saved = await app.inject({
          method: "PUT",
          url: "/v1/goal",
          headers: { authorization: "Bearer demo-customer-001" },
          payload: goal,
        });
        assert.equal(saved.statusCode, 200, saved.body);
      });
      const audit = new PostgresPolicyAuditStore(livePool);
      for (let n = 0; n < 3; n += 1) await audit.append(auditEntry(n));
      const anchor = await audit.anchor();
      assert.equal(anchor.brokenAt, null);

      // 2. Restart: a new server on the same database sees everything.
      await withApp(live, async (app) => {
        const read = (await readGoal(app)).json() as { goal: { targetDate: string } | null };
        assert.equal(read.goal?.targetDate, "2028-06-30");
        const ready = await app.inject({ method: "GET", url: "/ready" });
        assert.equal(ready.statusCode, 200, ready.body);
        assert.equal(
          (ready.json() as { checks: Record<string, string> }).checks.auditStore,
          "ok (database)",
        );
      });
      assert.equal(
        (await new PostgresPolicyAuditStore(livePool).verifyAgainstAnchor(anchor)).ok,
        true,
      );

      // 3. Restore: copy every table into a fresh schema, as a backup restored
      // elsewhere would be, then point a new server at the copy.
      const tables = await admin.query<{ table_name: string }>(
        "select table_name from information_schema.tables where table_schema = $1 and table_type = 'BASE TABLE'",
        [live],
      );
      assert.ok(tables.rows.length > 0);
      for (const { table_name: table } of tables.rows) {
        await admin.query(
          `create table ${restored}.${table} (like ${live}.${table} including all)`,
        );
        await admin.query(`insert into ${restored}.${table} select * from ${live}.${table}`);
      }
      await withApp(restored, async (app) => {
        const read = (await readGoal(app)).json() as { goal: { targetDate: string } | null };
        assert.equal(read.goal?.targetDate, "2028-06-30");
      });
      const restoredPool = new pg.Pool({ connectionString: urlForSchema(restored) });
      try {
        const result = await new PostgresPolicyAuditStore(restoredPool).verifyAgainstAnchor(anchor);
        assert.deepEqual(result, { ok: true, entries: 3, brokenAt: null });
      } finally {
        await restoredPool.end();
      }
    } finally {
      await livePool.end();
      await admin.query(`drop schema ${restored} cascade`);
      await admin.query(`drop schema ${live} cascade`);
      await admin.end();
    }
  },
);
