import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { runDatabaseAuditCommand } from "./database-audit.js";
import { PostgresPolicyAuditStore } from "./postgres-policy-audit-store.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
/** apps/api, where the command runs from. */
const API_PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** One policy audit entry; n keeps trace ids apart. */
const auditEntry = (n: number, decision: "allow" | "deny") =>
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
  "database audit commands: verify, anchor to a file, then verify-anchor catches a rewrite",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const schema = `audit_test_${randomUUID().replaceAll("-", "")}`;
    const setup = new pg.Pool({ connectionString: databaseUrl });
    await setup.query(`create schema ${schema}`);
    const pool = new pg.Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${schema}`,
    });
    const dir = await mkdtemp(join(tmpdir(), "eunomia-db-anchor-"));
    const anchorPath = join(dir, "anchors.jsonl");
    try {
      const store = new PostgresPolicyAuditStore(pool);
      const run = (command: "verify" | "anchor" | "verify-anchor") =>
        runDatabaseAuditCommand(command, { store, anchorPath, now: () => new Date(0) });

      // No anchor yet: verify-anchor says so instead of passing.
      const before = await run("verify-anchor");
      assert.equal(before.ok, false);
      assert.match(String(before.payload.reason), /no anchor yet/);

      for (let n = 0; n < 3; n += 1) await store.append(auditEntry(n, "deny"));
      assert.equal((await run("verify")).ok, true);
      const anchored = await run("anchor");
      assert.equal(anchored.ok, true);
      const line = JSON.parse((await readFile(anchorPath, "utf8")).trim()) as Record<
        string,
        unknown
      >;
      assert.equal(line.source, "postgres");
      assert.equal(line.entries, 3);
      assert.equal(line.timestamp, "1970-01-01T00:00:00.000Z");
      assert.equal((await run("verify-anchor")).ok, true);

      // A rewrite with recomputed hashes passes verify but not verify-anchor.
      await pool.query("delete from policy_audit");
      for (let n = 0; n < 3; n += 1) await store.append(auditEntry(n, "allow"));
      assert.equal((await run("verify")).ok, true);
      const after = await run("verify-anchor");
      assert.equal(after.ok, false);
      assert.match(String(after.payload.reason), /the log was rewritten/);

      // A broken chain is never anchored.
      await pool.query(
        "update policy_audit set decision = 'deny' where seq = (select min(seq) from policy_audit)",
      );
      const refused = await run("anchor");
      assert.equal(refused.ok, false);
      assert.match(String(refused.payload.reason), /no anchor written/);
    } finally {
      await rm(dir, { recursive: true, force: true });
      await pool.end();
      await setup.query(`drop schema ${schema} cascade`);
      await setup.end();
    }
  },
);

test("policy-audit:db refuses a missing --anchor value or an unknown flag, before touching anything", () => {
  const cases: Array<[string[], RegExp]> = [
    [["verify-anchor", "--anchor"], /--anchor/],
    [["verify-anchor", "--anchr", "x"], /unknown flag: --anchr/],
    [["verify", "extra"], /unexpected argument: extra/],
    [["rewrite"], /usage: policy-audit:db/],
  ];
  for (const [args, message] of cases) {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "src/policy-audit/database-audit-cli.ts", ...args],
      {
        cwd: API_PACKAGE_ROOT,
        env: { ...process.env, EUNOMIA_DATABASE_URL: "" },
        encoding: "utf-8",
      },
    );
    assert.equal(result.status, 2, `${args.join(" ")}: ${result.stderr}`);
    assert.match(result.stderr + result.stdout, message);
  }
});
