import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { PostgresPolicyAuditStore } from "./postgres-policy-audit-store.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
test(
  "the policy audit log in Postgres stays one unbroken hash chain, even with appends at once",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    // A schema of its own: a hash chain cannot lose entries, so the test never writes the real one.
    const schema = `audit_test_${randomUUID().replaceAll("-", "")}`;
    const setup = new pg.Pool({ connectionString: databaseUrl });
    await setup.query(`create schema ${schema}`);
    const pool = new pg.Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${schema}`,
    });
    const customerId = `customer-${randomUUID()}`;
    try {
      const store = new PostgresPolicyAuditStore(pool);
      const entry = (n: number) => ({
        traceId: `trace-${n}-${randomUUID()}`,
        customerId,
        intent: "balance",
        riskTier: "low" as const,
        actionClass: "read" as const,
        requiresReviewerApproval: false,
        decision: "allow" as const,
        outcome: "reply_served" as const,
        incidentTaxonomy: "successful_controlled_operation" as const,
        controlCategory: "action_policy" as const,
        timestamp: "2026-11-06T10:00:00.000Z",
      });
      await Promise.all(Array.from({ length: 6 }, (_, n) => store.append(entry(n) as never)));
      assert.equal((await store.verify()).brokenAt, null);
      // A changed entry breaks the chain where it was changed.
      await pool.query(
        "update policy_audit set record = replace(record, '\"allow\"', '\"deny\"') where seq = 3",
      );
      assert.equal((await store.verify()).brokenAt, 3);
    } finally {
      await pool.end();
      await setup.query(`drop schema ${schema} cascade`);
      await setup.end();
    }
  },
);
