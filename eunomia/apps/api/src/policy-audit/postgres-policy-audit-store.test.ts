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

test(
  "a changed column is caught too, not only a changed record: decision, customer, trace and hashes",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const schema = `audit_test_${randomUUID().replaceAll("-", "")}`;
    const setup = new pg.Pool({ connectionString: databaseUrl });
    await setup.query(`create schema ${schema}`);
    const pool = new pg.Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${schema}`,
    });
    try {
      const store = new PostgresPolicyAuditStore(pool);
      for (let n = 0; n < 5; n += 1) {
        await store.append({
          traceId: `trace-${n}`,
          customerId: "customer-a",
          intent: "balance",
          riskTier: "low",
          actionClass: "read",
          requiresReviewerApproval: false,
          decision: "deny",
          outcome: "reply_served",
          incidentTaxonomy: "successful_controlled_operation",
          controlCategory: "action_policy",
          timestamp: "2026-11-06T10:00:00.000Z",
        } as never);
      }
      assert.equal((await store.verify()).brokenAt, null);
      // Each change touches only a column a query might read, leaving the record text alone.
      // Each pair: the change, then the statement that puts the row back.
      const changes: Array<[number, string, string]> = [
        [
          2,
          "update policy_audit set decision = 'allow' where seq = 2",
          "update policy_audit set decision = 'deny' where seq = 2",
        ],
        [
          3,
          "update policy_audit set customer_id = 'customer-b' where seq = 3",
          "update policy_audit set customer_id = 'customer-a' where seq = 3",
        ],
        [
          4,
          "update policy_audit set trace_id = 'trace-other' where seq = 4",
          "update policy_audit set trace_id = 'trace-3' where seq = 4",
        ],
        [
          5,
          "update policy_audit set entry_hash = repeat('0', 64) where seq = 5",
          "update policy_audit set entry_hash = record::json->>'entryHash' where seq = 5",
        ],
        [
          5,
          "update policy_audit set previous_entry_hash = repeat('0', 64) where seq = 5",
          "update policy_audit p set previous_entry_hash = q.entry_hash from policy_audit q where p.seq = 5 and q.seq = 4",
        ],
      ];
      for (const [seq, change, restore] of changes) {
        await pool.query(change);
        assert.equal((await store.verify()).brokenAt, seq, change);
        await pool.query(restore);
        assert.equal((await store.verify()).brokenAt, null, restore);
      }
    } finally {
      await pool.end();
      await setup.query(`drop schema ${schema} cascade`);
      await setup.end();
    }
  },
);

/** One policy audit entry for the anchor test; n keeps trace ids apart. */
const anchorEntry = (n: number, decision: "allow" | "deny") =>
  ({
    traceId: `trace-${n}`,
    customerId: "customer-a",
    intent: "balance",
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    decision,
    outcome: "reply_served",
    incidentTaxonomy: "successful_controlled_operation",
    controlCategory: "action_policy",
    timestamp: "2026-11-06T10:00:00.000Z",
  }) as never;

test(
  "an anchor catches a rewrite of the whole chain, and a cut, that verify alone cannot see",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const schema = `audit_test_${randomUUID().replaceAll("-", "")}`;
    const setup = new pg.Pool({ connectionString: databaseUrl });
    await setup.query(`create schema ${schema}`);
    const pool = new pg.Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${schema}`,
    });
    try {
      const store = new PostgresPolicyAuditStore(pool);
      for (let n = 0; n < 4; n += 1) await store.append(anchorEntry(n, "deny"));
      const anchor = await store.anchor();
      assert.equal(anchor.entries, 4);

      // Entries added after the anchor are fine.
      await store.append(anchorEntry(4, "deny"));
      assert.deepEqual(await store.verifyAgainstAnchor(anchor), {
        ok: true,
        entries: 5,
        brokenAt: null,
      });

      // Someone with write access rewrites every entry and recomputes every hash:
      // the chain is consistent again, so verify alone passes.
      await pool.query("delete from policy_audit");
      for (let n = 0; n < 5; n += 1) await store.append(anchorEntry(n, "allow"));
      assert.equal((await store.verify()).brokenAt, null);
      const rewritten = await store.verifyAgainstAnchor(anchor);
      assert.equal(rewritten.ok, false);
      assert.match(rewritten.reason ?? "", /anchored entry 4 has a different hash/);

      // Cutting the log below the anchor is caught too.
      await pool.query(
        "delete from policy_audit where seq > (select min(seq) + 1 from policy_audit)",
      );
      const cut = await store.verifyAgainstAnchor(anchor);
      assert.equal(cut.ok, false);
      assert.match(cut.reason ?? "", /has 2 entries, fewer than the 4 anchored/);
    } finally {
      await pool.end();
      await setup.query(`drop schema ${schema} cascade`);
      await setup.end();
    }
  },
);
