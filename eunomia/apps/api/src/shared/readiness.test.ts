/**
 * Design review section 4: /health says the process is up; /ready says it can
 * serve turns safely. A fail-closed dependency (the audit store) that is not
 * usable makes /ready fail while /health still passes.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import { readiness } from "./readiness.js";
import { withTempDir } from "./test-temp-dir.js";

function appWith(dir: string, policyAuditPath: string) {
  return buildApp({
    approvalStorePath: join(dir, "a.json"),
    challengeStorePath: join(dir, "c.json"),
    traceStorePath: join(dir, "t.json"),
    policyAuditPath,
  });
}

test("ready when every dependency is usable", async () => {
  await withTempDir("eunomia-ready-", async (dir) => {
    const app = appWith(dir, join(dir, "p.jsonl"));
    try {
      const ready = await app.inject({ method: "GET", url: "/ready" });
      assert.equal(ready.statusCode, 200);
      const body = ready.json() as { ready: boolean; checks: Record<string, string> };
      assert.equal(body.ready, true);
      assert.equal(body.checks.auditStore, "ok");
    } finally {
      await app.close();
    }
  });
});

test("audit store not usable: /ready fails, /health still passes", async () => {
  await withTempDir("eunomia-ready-", async (dir) => {
    const auditPath = join(dir, "audit-is-a-folder");
    await mkdir(auditPath);
    const app = appWith(dir, auditPath);
    try {
      const ready = await app.inject({ method: "GET", url: "/ready" });
      assert.equal(ready.statusCode, 503);
      const body = ready.json() as { ready: boolean; checks: Record<string, string> };
      assert.equal(body.ready, false);
      assert.notEqual(body.checks.auditStore, "ok");
      assert.equal((await app.inject({ method: "GET", url: "/health" })).statusCode, 200);
    } finally {
      await app.close();
    }
  });
});

/**
 * With a database, the audit log, approvals and traces live in PostgreSQL,
 * so /ready must check PostgreSQL, not the file paths those stores would use
 * without one (issue #9, E08). The settings below are this test's own and
 * are put back afterwards.
 */
async function withSettings<T>(settings: Record<string, string>, run: () => Promise<T>) {
  const saved = Object.fromEntries(Object.keys(settings).map((name) => [name, process.env[name]]));
  Object.assign(process.env, settings);
  try {
    return await run();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("readiness takes a check function for a store that is not a file", async () => {
  const result = await readiness({
    auditStore: async () => "unavailable: connection refused",
    approvalStore: async () => "ok",
    traceStore: async () => "ok",
  });
  assert.equal(result.ready, false);
  assert.equal(result.checks.auditStore, "unavailable: connection refused");
  assert.equal(result.checks.approvalStore, "ok");
});

test("database unreachable: /ready fails on the database stores, though their unused file paths are fine", async () => {
  await withTempDir("eunomia-ready-db-down-", async (dir) => {
    await withSettings(
      {
        // Nothing listens on port 1: every query fails at once.
        EUNOMIA_DATABASE_URL: "postgres://eunomia@127.0.0.1:1/eunomia",
        EUNOMIA_POLICY_AUDIT_PATH: join(dir, "policy-audit.jsonl"),
        EUNOMIA_APPROVAL_STORE_PATH: join(dir, "approvals.json"),
        EUNOMIA_TRACE_STORE_PATH: join(dir, "traces.json"),
      },
      async () => {
        const app = buildApp({ logger: false });
        try {
          const ready = await app.inject({ method: "GET", url: "/ready" });
          const body = ready.json() as { ready: boolean; checks: Record<string, string> };
          assert.equal(ready.statusCode, 503);
          assert.equal(body.ready, false);
          for (const store of ["auditStore", "approvalStore", "traceStore"]) {
            // Generic on purpose: /ready is public, so no host, port or database name.
            assert.equal(
              body.checks[store],
              "unavailable: database not reachable or table not ready",
              store,
            );
          }
          assert.doesNotMatch(JSON.stringify(body.checks), /127\.0\.0\.1|ECONNREFUSED|eunomia@/);
          assert.equal((await app.inject({ method: "GET", url: "/health" })).statusCode, 200);
        } finally {
          await app.close();
        }
      },
    );
  });
});

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;

test(
  "database healthy: /ready passes even when the unused file paths are not usable",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    await withTempDir("eunomia-ready-db-up-", async (dir) => {
      const folderNotFile = join(dir, "a-folder");
      await mkdir(folderNotFile);
      await withSettings(
        {
          EUNOMIA_POLICY_AUDIT_PATH: folderNotFile,
          EUNOMIA_APPROVAL_STORE_PATH: folderNotFile,
          EUNOMIA_TRACE_STORE_PATH: folderNotFile,
        },
        async () => {
          const app = buildApp({ logger: false });
          try {
            const ready = await app.inject({ method: "GET", url: "/ready" });
            const body = ready.json() as { ready: boolean; checks: Record<string, string> };
            assert.equal(ready.statusCode, 200, JSON.stringify(body.checks));
            assert.equal(body.checks.auditStore, "ok (database)");
            assert.equal(body.checks.approvalStore, "ok (database)");
            assert.equal(body.checks.traceStore, "ok (database)");
          } finally {
            await app.close();
          }
        },
      );
    });
  },
);

/**
 * A stand-in for a pg pool: it answers queries with the given function and,
 * like the real pool, emits "error" when one of its idle connections is lost.
 */
function fakePool(query: () => Promise<unknown>) {
  return Object.assign(new EventEmitter(), { query }) as unknown as Parameters<
    Awaited<typeof import("../server.js")>["databaseStoreCheck"]
  >[0];
}

test("a database store check is reused for 30 seconds, so polling cannot pile onto the database", async () => {
  const { databaseStoreCheck } = await import("../server.js");
  let queries = 0;
  let now = 0;
  const pool = fakePool(async () => {
    queries += 1;
    return { rows: [] };
  });
  const warnings: object[] = [];
  const check = databaseStoreCheck(
    pool,
    { ready: async () => undefined },
    "traces",
    { warn: (details) => warnings.push(details) },
    () => now,
  );
  assert.equal(await check(), "ok (database)");
  now = 29_000;
  assert.equal(await check(), "ok (database)");
  assert.equal(queries, 1);
  now = 30_000;
  await check();
  assert.equal(queries, 2);
  assert.deepEqual(warnings, []);
});

test("a failed database store check is logged and reused for only 5 seconds", async () => {
  const { databaseStoreCheck } = await import("../server.js");
  let queries = 0;
  let now = 0;
  const pool = fakePool(async () => {
    queries += 1;
    throw new Error("connect ECONNREFUSED 10.0.0.5:5432");
  });
  const warnings: object[] = [];
  const check = databaseStoreCheck(
    pool,
    { ready: async () => undefined },
    "approvals",
    { warn: (details) => warnings.push(details) },
    () => now,
  );
  assert.equal(await check(), "unavailable: database not reachable or table not ready");
  now = 4_000;
  await check();
  assert.equal(queries, 1);
  now = 5_000;
  await check();
  assert.equal(queries, 2);
  assert.equal(warnings.length, 2);
});

test("a lost pool connection clears a cached 'ok' at once, so the next /ready checks the database again", async () => {
  const { databaseStoreCheck } = await import("../server.js");
  let queries = 0;
  let databaseUp = true;
  let now = 0;
  const pool = fakePool(async () => {
    queries += 1;
    if (!databaseUp) throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
    return { rows: [] };
  });
  const check = databaseStoreCheck(
    pool,
    { ready: async () => undefined },
    "traces",
    { warn: () => {} },
    () => now,
  );
  assert.equal(await check(), "ok (database)");
  assert.equal(queries, 1);

  // The database goes away 2 seconds later: the pool reports its idle connection lost.
  now = 2_000;
  databaseUp = false;
  pool.emit("error", new Error("terminating connection due to administrator command"));

  // Well inside the 30 seconds the "ok" would otherwise have been kept.
  assert.equal(await check(), "unavailable: database not reachable or table not ready");
  assert.equal(queries, 2);
});

test("a burst of pool errors causes at most one fresh store check a second", async () => {
  const { databaseStoreCheck } = await import("../server.js");
  let queries = 0;
  let now = 0;
  const pool = fakePool(async () => {
    queries += 1;
    return { rows: [] };
  });
  const check = databaseStoreCheck(
    pool,
    { ready: async () => undefined },
    "approvals",
    { warn: () => {} },
    () => now,
  );
  await check();
  assert.equal(queries, 1);

  // Five pooled connections dropped together, then a probe straight after.
  now = 100;
  for (let i = 0; i < 5; i += 1) pool.emit("error", new Error("connection lost"));
  await check();
  assert.equal(queries, 2, "one fresh check, not one per error");

  // Another error 0.2 s later (the database is flapping): polls inside the
  // next second still reuse the fresh answer...
  now = 300;
  pool.emit("error", new Error("connection lost"));
  await check();
  now = 1_000;
  await check();
  assert.equal(queries, 2);
  // ...and the error is not forgotten: once a second has passed it is checked again.
  now = 1_100;
  await check();
  assert.equal(queries, 3);
  // With no new error, the fresh "ok" is kept for the usual 30 seconds.
  now = 30_000;
  await check();
  assert.equal(queries, 3);
});

test("a pool error does not shorten a cached failure", async () => {
  const { databaseStoreCheck } = await import("../server.js");
  let queries = 0;
  let now = 0;
  const pool = fakePool(async () => {
    queries += 1;
    throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
  });
  const check = databaseStoreCheck(
    pool,
    { ready: async () => undefined },
    "policy_audit",
    { warn: () => {} },
    () => now,
  );
  await check();
  now = 2_000;
  pool.emit("error", new Error("connection lost"));
  await check();
  assert.equal(queries, 1, "the 5-second failure cache stands");
});

test("the once-a-second limit on error-driven checks ends exactly one second after the last one", async () => {
  const { databaseStoreCheck } = await import("../server.js");
  let queries = 0;
  let now = 0;
  const pool = fakePool(async () => {
    queries += 1;
    return { rows: [] };
  });
  const check = databaseStoreCheck(
    pool,
    { ready: async () => undefined },
    "traces",
    { warn: () => {} },
    () => now,
  );
  await check();
  now = 100;
  pool.emit("error", new Error("connection lost"));
  await check();
  assert.equal(queries, 2);
  now = 200;
  pool.emit("error", new Error("connection lost"));
  now = 1_099;
  await check();
  assert.equal(queries, 2, "999 ms after the last error-driven check: still waiting");
  now = 1_100;
  await check();
  assert.equal(queries, 3, "exactly 1 second after it: checked again");
});
