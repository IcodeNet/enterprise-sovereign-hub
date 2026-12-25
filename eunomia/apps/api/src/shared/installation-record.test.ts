/**
 * A database belongs to one installation (E03, doc 24 gap G8): the offline
 * half. No database: a stand-in that keeps the one-row table in memory runs
 * the same claim the server runs at start-up. The same cases against a real
 * PostgreSQL are in installation-record-postgres.test.ts.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  CLAIM_RETRY_FIRST_MS,
  CLAIM_RETRY_MAX_MS,
  claimDatabase,
  claimDatabaseAtStart,
  InstallationMismatchError,
  installationIdentityFromEnv,
  type InstallationIdentity,
  type Queryable,
} from "./installation-record.js";

/** A stand-in database holding only `installation_record` (null: no row yet). */
function memoryDatabase(recorded: string | null = null) {
  const state = { recorded, statements: [] as string[] };
  const db = {
    query: async (text: string, values?: unknown[]) => {
      state.statements.push(text);
      if (text.includes("insert into installation_record")) {
        if (state.recorded !== null) return { rowCount: 0, rows: [] };
        state.recorded = String(values?.[0]);
        return { rowCount: 1, rows: [{ installation_id: state.recorded }] };
      }
      if (text.startsWith("select installation_id")) {
        const rows = state.recorded === null ? [] : [{ installation_id: state.recorded }];
        return { rowCount: rows.length, rows };
      }
      return { rowCount: 0, rows: [] }; // the lock and "create table if not exists"
    },
  } as unknown as Queryable;
  return { db, state };
}

const as = (id: string): InstallationIdentity => ({ id, source: "EUNOMIA_INSTALLATION" });
const quietLog = { info: () => {}, warn: () => {} };

test("the id is EUNOMIA_INSTALLATION_ID when set, else the installation's name, else eunomia", () => {
  assert.deepEqual(installationIdentityFromEnv({}), {
    id: "eunomia",
    source: "EUNOMIA_INSTALLATION",
  });
  assert.deepEqual(installationIdentityFromEnv({ EUNOMIA_INSTALLATION: "brookfield" }), {
    id: "brookfield",
    source: "EUNOMIA_INSTALLATION",
  });
  assert.deepEqual(
    installationIdentityFromEnv({
      EUNOMIA_INSTALLATION: "brookfield",
      EUNOMIA_INSTALLATION_ID: " brookfield-live ",
    }),
    { id: "brookfield-live", source: "EUNOMIA_INSTALLATION_ID" },
  );
});

test("an unusable EUNOMIA_INSTALLATION_ID stops the start with a message naming the setting", () => {
  for (const bad of ["two words", "x".repeat(101), 'quote"d']) {
    assert.throws(
      () => installationIdentityFromEnv({ EUNOMIA_INSTALLATION_ID: bad }),
      /^Error: EUNOMIA_INSTALLATION_ID is not usable/,
    );
  }
});

test("offline: a database with no record is recorded, and the same id then matches", async () => {
  const { db, state } = memoryDatabase();
  assert.equal(await claimDatabase(db, as("eunomia")), "recorded");
  assert.equal(state.recorded, "eunomia");
  // The table is created under the shared start-up lock (shared/postgres-migrate.ts).
  assert.match(state.statements[0] ?? "", /pg_advisory_xact_lock\(4242007\)/);
  assert.match(state.statements[0] ?? "", /create table if not exists installation_record/);
  assert.equal(await claimDatabase(db, as("eunomia")), "matches");
  assert.equal(state.recorded, "eunomia");
});

test("offline: a database recorded for another installation is refused with a plain message", async () => {
  const { db, state } = memoryDatabase("tidewell");
  await assert.rejects(
    claimDatabase(db, { id: "brookfield", source: "EUNOMIA_INSTALLATION_ID" }),
    (error: unknown) => {
      assert.ok(error instanceof InstallationMismatchError);
      assert.equal(error.recorded, "tidewell");
      assert.match(error.message, /This database belongs to another installation/);
      assert.match(error.message, /recorded for installation "tidewell"/);
      assert.match(error.message, /runs as "brookfield" \(from EUNOMIA_INSTALLATION_ID\)/);
      assert.match(error.message, /EUNOMIA_DATABASE_URL/);
      assert.match(error.message, /EUNOMIA_INSTALLATION_ID="tidewell"/);
      return true;
    },
  );
  assert.equal(state.recorded, "tidewell", "the record is never overwritten");
});

test("offline: at start, a mismatch stops at once, without retrying", async () => {
  const { db } = memoryDatabase("tidewell");
  const waits: number[] = [];
  await assert.rejects(
    claimDatabaseAtStart({
      databaseUrl: "postgres://unused",
      env: { EUNOMIA_INSTALLATION: "brookfield" },
      log: quietLog,
      attempt: (running) => claimDatabase(db, running),
      wait: async (ms) => {
        waits.push(ms);
      },
    }),
    InstallationMismatchError,
  );
  assert.deepEqual(waits, []);
});

test("offline: at start, an unreachable database is retried with a growing wait, then recorded", async () => {
  const { db, state } = memoryDatabase();
  const waits: number[] = [];
  let tries = 0;
  const infos: string[] = [];
  await claimDatabaseAtStart({
    databaseUrl: "postgres://unused",
    env: {},
    log: { info: (_o, message) => infos.push(message), warn: () => {} },
    attempt: async (running) => {
      tries += 1;
      if (tries <= 8) throw new Error("connect ECONNREFUSED");
      return claimDatabase(db, running);
    },
    wait: async (ms) => {
      waits.push(ms);
    },
  });
  assert.equal(state.recorded, "eunomia");
  assert.equal(waits[0], CLAIM_RETRY_FIRST_MS);
  assert.equal(waits[1], CLAIM_RETRY_FIRST_MS * 2);
  assert.equal(Math.max(...waits), CLAIM_RETRY_MAX_MS);
  assert.match(infos[0] ?? "", /first start on it, or first since the upgrade/);
});
