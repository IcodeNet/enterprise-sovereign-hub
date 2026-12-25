/**
 * A database belongs to one installation (E03, doc 24 gap G8), against a real
 * PostgreSQL: a fresh database records the id, the same id starts again, a
 * different id is refused, and a database from before this change (its tables
 * there, no record) is recorded on its first start after the upgrade. Each
 * test has a schema of its own (a named group of tables), so it never meets
 * another test's record. The last test starts the real server (src/server.ts) in a
 * process of its own and checks that it exits before creating any table. Runs
 * only with EUNOMIA_DATABASE_URL set (CI sets it);
 * the offline half is installation-record.test.ts.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import pg from "pg";
import {
  claimDatabase,
  claimDatabaseAtStart,
  InstallationMismatchError,
  type InstallationIdentity,
} from "./installation-record.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
const needsDatabase = {
  skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)",
};
const as = (id: string): InstallationIdentity => ({ id, source: "EUNOMIA_INSTALLATION" });
const quietLog = { info: () => {}, warn: () => {} };

/** Runs `body` with the address and a pool of a throwaway schema, dropped afterwards. */
async function withSchema(body: (url: string, pool: pg.Pool) => Promise<void>): Promise<void> {
  const schema = `installation_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Pool({ connectionString: databaseUrl });
  await admin.query(`create schema ${schema}`);
  const url = new URL(databaseUrl ?? "");
  url.searchParams.set("options", `-c search_path=${schema}`);
  const pool = new pg.Pool({ connectionString: url.toString() });
  try {
    await body(url.toString(), pool);
  } finally {
    await pool.end();
    await admin.query(`drop schema ${schema} cascade`);
    await admin.end();
  }
}

test("database mode: a fresh database records the installation id", needsDatabase, async () => {
  await withSchema(async (url, pool) => {
    await claimDatabaseAtStart({
      databaseUrl: url,
      env: { EUNOMIA_INSTALLATION: "brookfield" },
      log: quietLog,
    });
    const rows = await pool.query("select id, installation_id from installation_record");
    assert.deepEqual(rows.rows, [{ id: 1, installation_id: "brookfield" }]);
  });
});

test(
  "database mode: the same id starts again; a different id is refused",
  needsDatabase,
  async () => {
    await withSchema(async (url, pool) => {
      assert.equal(await claimDatabase(pool, as("tidewell")), "recorded");
      assert.equal(await claimDatabase(pool, as("tidewell")), "matches");
      await claimDatabaseAtStart({
        databaseUrl: url,
        env: { EUNOMIA_INSTALLATION_ID: "tidewell" },
        log: quietLog,
      });
      await assert.rejects(
        claimDatabaseAtStart({
          databaseUrl: url,
          env: { EUNOMIA_INSTALLATION: "brookfield" },
          log: quietLog,
        }),
        (error: unknown) => {
          assert.ok(error instanceof InstallationMismatchError);
          assert.match(error.message, /recorded for installation "tidewell"/);
          assert.match(error.message, /runs as "brookfield" \(from EUNOMIA_INSTALLATION/);
          return true;
        },
      );
      const rows = await pool.query("select installation_id from installation_record");
      assert.deepEqual(rows.rows, [{ installation_id: "tidewell" }]);
    });
  },
);

test(
  "database mode: a database from before the record (tables, no record) is recorded on its first start",
  needsDatabase,
  async () => {
    await withSchema(async (url, pool) => {
      // Stands in for an existing installation's data: a table of its own, no installation_record.
      await pool.query("create table conversations (id text primary key)");
      await pool.query("insert into conversations values ('kept')");
      await claimDatabaseAtStart({ databaseUrl: url, env: {}, log: quietLog });
      const record = await pool.query("select installation_id from installation_record");
      assert.deepEqual(record.rows, [{ installation_id: "eunomia" }]);
      const kept = await pool.query("select id from conversations");
      assert.deepEqual(kept.rows, [{ id: "kept" }]);
    });
  },
);

test(
  "database mode: two installations starting together on an empty database: one records, the other is refused",
  needsDatabase,
  async () => {
    await withSchema(async (_url, pool) => {
      const results = await Promise.allSettled([
        claimDatabase(pool, as("brookfield")),
        claimDatabase(pool, as("tidewell")),
      ]);
      const recorded = results.filter((r) => r.status === "fulfilled");
      const refused = results.filter(
        (r) => r.status === "rejected" && r.reason instanceof InstallationMismatchError,
      );
      assert.equal(recorded.length, 1);
      assert.equal(refused.length, 1);
    });
  },
);

test(
  "database mode: the real server, started on another installation's database, exits with code 1 and changes nothing",
  needsDatabase,
  async () => {
    await withSchema(async (url, pool) => {
      await claimDatabase(pool, as("tidewell"));
      const apiDir = fileURLToPath(new URL("../..", import.meta.url));
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        EUNOMIA_DATABASE_URL: url,
        EUNOMIA_INSTALLATION: "brookfield",
        PORT: "0",
      };
      delete env.EUNOMIA_INSTALLATION_ID;
      // The server's own start, as `pnpm dev` runs it, in a process of its own.
      const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
        cwd: apiDir,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.on("data", (chunk) => (output += String(chunk)));
      child.stderr.on("data", (chunk) => (output += String(chunk)));
      const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
      const code = await new Promise<number | null>((resolve) => child.on("exit", resolve));
      clearTimeout(timer);
      assert.equal(code, 1, `expected exit code 1; output:\n${output}`);
      assert.match(output, /This database belongs to another installation/);
      assert.match(output, /recorded for installation "tidewell"/);
      const tables = await pool.query<{ table_name: string }>(
        "select table_name from information_schema.tables where table_schema = current_schema() order by 1",
      );
      assert.deepEqual(
        tables.rows.map((row) => row.table_name),
        ["installation_record"],
        "no store created its tables",
      );
    });
  },
);
