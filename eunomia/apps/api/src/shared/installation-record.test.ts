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
  checkDatabaseUrlReadable,
  claimDatabaseAtStart,
  InstallationCheckStoppedError,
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
  assert.deepEqual(installationIdentityFromEnv({}), { id: "eunomia", source: "default" });
  assert.deepEqual(installationIdentityFromEnv({ EUNOMIA_INSTALLATION: "  " }), {
    id: "eunomia",
    source: "default",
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

/** The mismatch message for a server with these settings on a database recorded for "tidewell". */
async function refusedMessage(env: NodeJS.ProcessEnv): Promise<string> {
  const { db } = memoryDatabase("tidewell");
  try {
    await claimDatabase(db, installationIdentityFromEnv(env));
  } catch (error) {
    assert.ok(error instanceof InstallationMismatchError);
    return error.message;
  }
  throw new Error("expected a refusal");
}

test("offline: the mismatch message names the default only when no setting is set", async () => {
  const named = await refusedMessage({ EUNOMIA_INSTALLATION: "brookfield" });
  assert.match(named, /runs as "brookfield" \(from EUNOMIA_INSTALLATION\)\./);
  assert.doesNotMatch(named, /default/);
  const unset = await refusedMessage({});
  assert.match(
    unset,
    /runs as "eunomia" \(the default "eunomia", because neither EUNOMIA_INSTALLATION_ID nor EUNOMIA_INSTALLATION is set\)/,
  );
});

const PASSWORD = "Sup3r-secret-pw";
const DATABASE = `postgres://eunomia:${PASSWORD}@db.example.internal:5432/eunomia`;

/** A database error as the pg driver gives it: the message plus the SQLSTATE code. */
function pgError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

for (const [code, message] of [
  ["28P01", 'password authentication failed for user "eunomia"'],
  ["28000", 'role "eunomia" is not permitted to log in'],
  ["42501", "permission denied for schema public"],
]) {
  test(`offline: at start, database error ${code} stops at once, without retrying or showing the password`, async () => {
    const waits: number[] = [];
    const warnings: unknown[] = [];
    let tries = 0;
    await assert.rejects(
      claimDatabaseAtStart({
        databaseUrl: DATABASE,
        env: {},
        log: { info: () => {}, warn: (o) => warnings.push(o) },
        attempt: async () => {
          tries += 1;
          throw pgError(code!, message!);
        },
        wait: async (ms) => {
          waits.push(ms);
        },
      }),
      (error: unknown) => {
        assert.ok(error instanceof InstallationCheckStoppedError);
        assert.match(error.message, /trying again will not help/);
        assert.match(error.message, /EUNOMIA_DATABASE_URL/);
        assert.ok(error.message.includes(`code ${code}`));
        assert.ok(!error.message.includes(PASSWORD), "the password is never shown");
        assert.ok(!error.message.includes("db.example.internal"), "nor the address");
        return true;
      },
    );
    assert.equal(tries, 1);
    assert.deepEqual(waits, []);
    assert.deepEqual(warnings, []);
  });
}

test("offline: at start, an address that cannot be read stops before any try, without showing it", async () => {
  for (const unreadable of [
    `postgres://eunomia:${PASSWORD}@db.example.internal:not-a-port/eunomia`,
    `eunomia:${PASSWORD} at db.example.internal`,
  ]) {
    let tries = 0;
    await assert.rejects(
      claimDatabaseAtStart({
        databaseUrl: unreadable,
        env: {},
        log: quietLog,
        attempt: async () => {
          tries += 1;
          return "recorded";
        },
        wait: async () => {},
      }),
      (error: unknown) => {
        assert.ok(error instanceof InstallationCheckStoppedError);
        assert.match(error.message, /EUNOMIA_DATABASE_URL cannot be read as a database address/);
        assert.ok(!error.message.includes(PASSWORD));
        assert.ok(!error.message.includes("db.example.internal"));
        return true;
      },
    );
    assert.equal(tries, 0);
  }
});

test("offline: at start, connection errors and other database errors are still retried", async () => {
  const { db, state } = memoryDatabase();
  const failures = [
    Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" }),
    Object.assign(new Error("getaddrinfo ENOTFOUND db"), { code: "ENOTFOUND" }),
    new Error("Connection terminated due to connection timeout"),
    pgError("57P03", "the database system is starting up"),
    pgError("57014", "canceling statement due to statement timeout"),
  ];
  const waits: number[] = [];
  await claimDatabaseAtStart({
    databaseUrl: DATABASE,
    env: {},
    log: quietLog,
    attempt: async (running) => {
      const next = failures.shift();
      if (next) throw next;
      return claimDatabase(db, running);
    },
    wait: async (ms) => {
      waits.push(ms);
    },
  });
  assert.equal(waits.length, 5);
  assert.equal(state.recorded, "eunomia");
});

test("offline: the address forms the database driver reads are accepted", () => {
  for (const readable of [
    "postgres://eunomia@localhost/eunomia",
    "postgresql://eunomia:pw@db:5432/eunomia?sslmode=require",
    "socket:/var/run/postgresql?db=eunomia",
    "/var/run/postgresql eunomia",
    // Odd passwords still reach the database, which then answers for itself.
    "postgres://eunomia:pa ss@localhost/eunomia",
    "postgres://eunomia:p%zz@localhost/eunomia",
  ]) {
    assert.doesNotThrow(() => checkDatabaseUrlReadable(readable), readable);
  }
});
