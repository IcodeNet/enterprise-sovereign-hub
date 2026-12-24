/**
 * The Settings panel's route, GET /v1/dev/settings (E09, issue #10; doc 23,
 * section 3, item 3): who may read it, and that its answer holds exactly the
 * allowlisted fields, read from the server's own settings. The secret check
 * with secret-looking settings is dev-settings-secrets.test.ts.
 *
 * Offline: no model. The last test uses the shared test database, and is
 * skipped without EUNOMIA_DATABASE_URL.
 */
import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { assertNoSecret } from "../admin/test-secret-check.js";
import { withRouteTableApp } from "../auth/test-route-table.js";
import { buildApp } from "../server.js";
import { QUOTA_REASON } from "../shared/circuit-breaker.js";
import { SETTINGS_FIELDS, SETTINGS_PANEL_ROUTE, type SettingsView } from "./dev-settings.js";

const CUSTOMER = { authorization: "Bearer demo-customer-001" };
const REVIEWER = { authorization: "Bearer demo-reviewer-001" };
const URL_PATH = SETTINGS_PANEL_ROUTE.split(" ")[1]!;

/** Runs settings with the given environment values, then restores them exactly. */
async function withEnv<T>(values: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const saved = new Map(Object.keys(values).map((name) => [name, process.env[name]]));
  Object.assign(process.env, values);
  try {
    return await run();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("a customer is refused 403 with the refusal and nothing else; no sign-in is 401", async () => {
  await withRouteTableApp(async (app) => {
    const refused = await app.inject({ method: "GET", url: URL_PATH, headers: CUSTOMER });
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.body, JSON.stringify({ error: "reviewer role required" }));

    const none = await app.inject({ method: "GET", url: URL_PATH });
    assert.equal(none.statusCode, 401);
    assert.ok(!none.body.includes("strictAudit"));
  });
});

test("a reviewer gets exactly the allowlisted fields, read from the server's own settings", async () => {
  await withEnv(
    {
      EUNOMIA_RATE_LIMIT_PER_MINUTE: "12",
      EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE: "240",
      EUNOMIA_MONTHLY_CEILING_GBP: "7",
      EUNOMIA_RELEASE: "0123456789abcdef0123456789abcdef01234567",
    },
    () =>
      withRouteTableApp(async (app) => {
        const response = await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER });
        assert.equal(response.statusCode, 200);
        const view = response.json() as SettingsView;
        assert.deepEqual(Object.keys(view), [...SETTINGS_FIELDS]);
        assert.deepEqual(view.database, { configured: false });
        assert.deepEqual(view.strictAudit, {
          outcomes: [],
          allowed: ["input_blocked", "policy_misconfiguration", "policy_denied"],
        });
        assert.deepEqual(view.rateLimits, {
          customerTurnsPerMinute: 12,
          platformKeyCallsPerMinute: 240,
        });
        // Unit tests keep the spend guard off (spend-config.ts); the ceiling is still the setting's.
        assert.deepEqual(view.spendGuard, { on: false, monthlyCeilingGbp: 7 });
        assert.deepEqual(view.sharedState, {
          rateLimits: "memory",
          breakers: "memory",
          idempotentReplies: "memory",
          inboundReplayGuard: "memory",
        });
        assert.deepEqual(view.quotaBreakers, { listed: false, reason: "breakers kept in memory" });
        assert.equal(typeof view.allowedOrigins.count, "number");
        assert.deepEqual(view.build, { release: "0123456789abcdef0123456789abcdef01234567" });
      }),
  );
});

test("the strict audit outcomes shown are the ones the server parsed at start", async () => {
  await withEnv({ EUNOMIA_POLICY_AUDIT_STRICT_OUTCOMES: " policy_denied , input_blocked" }, () =>
    withRouteTableApp(async (app) => {
      const view = (
        await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER })
      ).json() as SettingsView;
      assert.deepEqual(view.strictAudit.outcomes, ["policy_denied", "input_blocked"]);
    }),
  );
});

test("with developer tools off the route is still served for the staff page (/admin): a reviewer reads it, a customer is refused 403", async () => {
  await withRouteTableApp(
    async (app) => {
      const reviewer = await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER });
      assert.equal(reviewer.statusCode, 200);
      assert.deepEqual(Object.keys(reviewer.json() as SettingsView), [...SETTINGS_FIELDS]);
      const customer = await app.inject({ method: "GET", url: URL_PATH, headers: CUSTOMER });
      assert.equal(customer.statusCode, 403);
      assert.deepEqual(customer.json(), { error: "reviewer role required" });
    },
    { devTools: false },
  );
});

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;

test(
  "with the database: stores in PostgreSQL, an open quota breaker listed with when it closes, no address shown",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const app = buildApp({ logger: false, devTools: true });
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const name = `compose:settings-panel-test-${process.pid}`;
    try {
      await app.ready();
      // The first read makes the breaker table; then one quota breaker is opened for an hour.
      const first = (
        await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER })
      ).json() as SettingsView;
      assert.equal(first.quotaBreakers.listed, true);
      await pool.query(
        `insert into dependency_breakers (breaker_name, open_until, reason)
         values ($1, clock_timestamp() + interval '1 hour', $2)`,
        [name, QUOTA_REASON],
      );
      const response = await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER });
      assert.equal(response.statusCode, 200);
      const view = response.json() as SettingsView;
      assert.deepEqual(view.database, { configured: true });
      assert.deepEqual(view.sharedState, {
        rateLimits: "postgres",
        breakers: "postgres",
        idempotentReplies: "postgres",
        inboundReplayGuard: "postgres",
      });
      assert.ok(view.quotaBreakers.listed);
      const row = view.quotaBreakers.open.find((breaker) => breaker.name === name);
      assert.ok(row, "the open breaker is listed");
      const closesIn = Date.parse(row.closesAt) - Date.now();
      assert.ok(closesIn > 50 * 60_000 && closesIn <= 61 * 60_000, `closes in ${closesIn} ms`);
      const url = new URL(databaseUrl!);
      assertNoSecret(response.body, [databaseUrl!, `${url.username}:${url.password}@`]);
    } finally {
      await pool.query("delete from dependency_breakers where breaker_name = $1", [name]);
      await pool.end();
      await app.close();
    }
  },
);
