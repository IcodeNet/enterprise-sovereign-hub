/**
 * The partner and key list's route, GET /v1/dev/partners (E09, issue #10;
 * doc 23, section 3, item 4): who may read it, what it lists, and that no
 * key's secret or hash is ever in the answer.
 *
 * The keys and grants are kept in memory here (the stores the route tests
 * use, platform/keys.ts and platform/customer-grants.ts) and, in the last
 * test, in PostgreSQL: those are the two stores the public API has; there is
 * no file store for keys.
 *
 * Offline: no model. The last test uses the shared test database, and is
 * skipped without EUNOMIA_DATABASE_URL.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import pg from "pg";
import { assertNoSecret } from "../admin/test-secret-check.js";
import { buildApp } from "../server.js";
import { MemoryPublicConversationStore } from "../platform/conversations.js";
import { MemoryCustomerGrantStore, type CustomerGrantStore } from "../platform/customer-grants.js";
import {
  MemoryPlatformKeyStore,
  newPlatformKey,
  type PlatformKey,
  type PlatformKeyStore,
} from "../platform/keys.js";
import { PostgresCustomerGrantStore } from "../platform/postgres-customer-grants.js";
import { PostgresPlatformKeyStore } from "../platform/postgres-keys.js";
import { withoutEnv } from "../shared/test-env.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import {
  CUSTOMERS_SHOWN_PER_PARTNER,
  KEY_FIELDS,
  PARTNERS_PANEL_ROUTE,
  type PartnersView,
} from "./dev-partners.js";

const CUSTOMER = { authorization: "Bearer demo-customer-001" };
const REVIEWER = { authorization: "Bearer demo-reviewer-001" };
const URL_PATH = PARTNERS_PANEL_ROUTE.split(" ")[1]!;

type App = ReturnType<typeof buildApp>;
type Stores = { keys: PlatformKeyStore; customerGrants: CustomerGrantStore } | null;

/**
 * Runs `run` with a server whose public API uses these stores (null: no
 * public API, as on a server with no database). The database address is
 * removed so nothing else touches a real database.
 */
async function withApp(
  stores: Stores,
  run: (app: App) => Promise<void>,
  options: { devTools?: boolean } = {},
): Promise<void> {
  await withoutEnv(["EUNOMIA_DATABASE_URL"], () =>
    withTempDir("eunomia-dev-partners-", async (dir) => {
      const app = buildApp({
        logger: false,
        devTools: options.devTools ?? true,
        approvalStorePath: join(dir, "approvals.json"),
        challengeStorePath: join(dir, "challenges.json"),
        traceStorePath: join(dir, "traces.json"),
        policyAuditPath: join(dir, "policy-audit.jsonl"),
        ...(stores
          ? { publicApi: { ...stores, publicConversations: new MemoryPublicConversationStore() } }
          : {}),
      });
      try {
        await app.ready();
        await run(app);
      } finally {
        await app.close();
      }
    }),
  );
}

/** Adds a key to the store and returns its secret and stored hash, so a test can look for both. */
async function addKey(
  store: PlatformKeyStore,
  input: { name: string; partnerId: string; scope?: "runtime" | "config"; expiresAt?: string },
  now: string,
): Promise<{ key: PlatformKey; secret: string }> {
  const made = newPlatformKey({
    name: input.name,
    scope: input.scope ?? "runtime",
    partnerId: input.partnerId,
    now,
    expiresAt: input.expiresAt ?? null,
  });
  await store.insert(made.key);
  return made;
}

/** The checks every answer must pass: no secret, no hash, and each key exactly the allowlist. */
function assertNoKeyMaterial(body: string, made: Array<{ key: PlatformKey; secret: string }>) {
  assert.ok(!body.includes("secretHash"), "the hash field's name appears");
  assert.ok(!body.includes("secret_hash"), "the hash column's name appears");
  assert.ok(!body.includes("eu_pk_"), "a key secret's prefix appears");
  assertNoSecret(
    body,
    made.flatMap(({ key, secret }) => [secret, key.secretHash]),
  );
  for (const partner of (JSON.parse(body) as PartnersView).partners) {
    for (const key of partner.keys) assert.deepEqual(Object.keys(key), [...KEY_FIELDS]);
  }
}

test("a customer is refused 403 with the refusal and nothing else; no sign-in is 401", async () => {
  const keys = new MemoryPlatformKeyStore();
  const made = await addKey(
    keys,
    { name: "Tidewell live", partnerId: "tidewell" },
    "2026-12-01T09:00:00.000Z",
  );
  const grants = new MemoryCustomerGrantStore({ tidewell: ["cust-42"] });
  await withApp({ keys, customerGrants: grants }, async (app) => {
    const refused = await app.inject({ method: "GET", url: URL_PATH, headers: CUSTOMER });
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.body, JSON.stringify({ error: "reviewer role required" }));

    const none = await app.inject({ method: "GET", url: URL_PATH });
    assert.equal(none.statusCode, 401);
    for (const body of [refused.body, none.body]) {
      assert.ok(
        !body.includes("tidewell") && !body.includes("cust-42"),
        "a partner or customer leaked",
      );
      assert.ok(!body.includes(made.secret) && !body.includes(made.key.secretHash));
    }
  });
});

test("a reviewer sees every partner from keys and grants, each key's times and status, and the granted customers; never a secret or hash", async () => {
  const keys = new MemoryPlatformKeyStore();
  const grants = new MemoryCustomerGrantStore();
  const made = [
    await addKey(
      keys,
      { name: "Tidewell live", partnerId: "tidewell" },
      "2026-12-01T09:00:00.000Z",
    ),
    await addKey(
      keys,
      { name: "Tidewell old", partnerId: "tidewell", expiresAt: "2026-12-02T09:00:00.000Z" },
      "2026-11-01T09:00:00.000Z",
    ),
    await addKey(
      keys,
      { name: "Brookfield config", partnerId: "brookfield-council", scope: "config" },
      "2026-12-03T09:00:00.000Z",
    ),
    await addKey(
      keys,
      { name: "Before partners", partnerId: "legacy" },
      "2026-10-01T09:00:00.000Z",
    ),
  ];
  await keys.revoke(made[2]!.key.keyId, "2026-12-04T09:00:00.000Z");
  await keys.touch(made[0]!.key.keyId, "2026-12-05T09:00:00.000Z");
  await grants.grant("tidewell", "cust-b", "2026-12-01T10:00:00.000Z");
  await grants.grant("tidewell", "cust-a", "2026-12-01T11:00:00.000Z");
  // A partner with a grant but no key yet is still a partner.
  await grants.grant("harbour-bank", "cust-z", "2026-12-06T09:00:00.000Z");

  await withApp({ keys, customerGrants: grants }, async (app) => {
    const response = await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER });
    assert.equal(response.statusCode, 200);
    const view = response.json() as PartnersView;
    assert.deepEqual(view.publicApi, { on: true });
    assert.deepEqual(
      view.partners.map((partner) => partner.partnerId),
      ["brookfield-council", "harbour-bank", "legacy", "tidewell"],
    );
    const [brookfield, harbour, legacy, tidewell] = view.partners;
    assert.deepEqual(brookfield, {
      partnerId: "brookfield-council",
      legacy: false,
      keys: [
        {
          keyId: made[2]!.key.keyId,
          name: "Brookfield config",
          scope: "config",
          status: "revoked",
          createdAt: "2026-12-03T09:00:00.000Z",
          expiresAt: null,
          revokedAt: "2026-12-04T09:00:00.000Z",
          lastUsedAt: null,
        },
      ],
      customers: [],
      customerCount: 0,
    });
    assert.deepEqual(harbour, {
      partnerId: "harbour-bank",
      legacy: false,
      keys: [],
      customers: [{ customerId: "cust-z", grantedAt: "2026-12-06T09:00:00.000Z" }],
      customerCount: 1,
    });
    assert.equal(legacy!.legacy, true);
    // Oldest key first; the expired one says so; the one used shows when.
    assert.deepEqual(
      tidewell!.keys.map((key) => [key.name, key.status, key.lastUsedAt]),
      [
        ["Tidewell old", "expired", null],
        ["Tidewell live", "live", "2026-12-05T09:00:00.000Z"],
      ],
    );
    assert.deepEqual(
      tidewell!.customers.map((customer) => customer.customerId),
      ["cust-a", "cust-b"],
    );
    assertNoKeyMaterial(response.body, made);
  });
});

test("no partner yet: an empty list, with the public API on", async () => {
  await withApp(
    { keys: new MemoryPlatformKeyStore(), customerGrants: new MemoryCustomerGrantStore() },
    async (app) => {
      const response = await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER });
      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.json(), { publicApi: { on: true }, partners: [] });
    },
  );
});

test("no public API (no database): the answer says so and lists no partner", async () => {
  await withApp(null, async (app) => {
    const response = await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      publicApi: { on: false, reason: "no database" },
      partners: [],
    });
  });
});

test("a partner's customers are listed up to the cap and all counted", async () => {
  const many = Array.from(
    { length: CUSTOMERS_SHOWN_PER_PARTNER + 5 },
    (_, i) => `cust-${String(i).padStart(4, "0")}`,
  );
  await withApp(
    {
      keys: new MemoryPlatformKeyStore(),
      customerGrants: new MemoryCustomerGrantStore({ tidewell: many }),
    },
    async (app) => {
      const view = (
        await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER })
      ).json() as PartnersView;
      assert.equal(view.partners[0]!.customers.length, CUSTOMERS_SHOWN_PER_PARTNER);
      assert.equal(view.partners[0]!.customerCount, CUSTOMERS_SHOWN_PER_PARTNER + 5);
    },
  );
});

test("a failed read answers 503 with a fixed sentence, never the error's own text", async () => {
  const leaky = [
    "postgres://",
    "eunomia_admin:",
    "pw-",
    "do-not-show",
    "@db.internal/eunomia",
  ].join("");
  // Only the read the route makes fails; the class's other methods are its own.
  class BrokenKeyStore extends MemoryPlatformKeyStore {
    public override async list(): Promise<PlatformKey[]> {
      throw new Error(`connect failed: ${leaky}`);
    }
  }
  const broken = new BrokenKeyStore();
  await withApp({ keys: broken, customerGrants: new MemoryCustomerGrantStore() }, async (app) => {
    const response = await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER });
    assert.equal(response.statusCode, 503);
    assert.equal(response.body, JSON.stringify({ error: "the partner list could not be read" }));
  });
});

test("with developer tools off the route is still served for the staff page (/admin): a reviewer reads it, a customer is refused 403", async () => {
  await withApp(
    { keys: new MemoryPlatformKeyStore(), customerGrants: new MemoryCustomerGrantStore() },
    async (app) => {
      const reviewer = await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER });
      assert.equal(reviewer.statusCode, 200);
      const customer = await app.inject({ method: "GET", url: URL_PATH, headers: CUSTOMER });
      assert.equal(customer.statusCode, 403);
      assert.equal(customer.body, JSON.stringify({ error: "reviewer role required" }));
    },
    { devTools: false },
  );
});

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;

test(
  "with the database: keys and grants read from PostgreSQL, a customer refused, no secret, hash or address shown",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const app = buildApp({ logger: false, devTools: true });
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const keys = new PostgresPlatformKeyStore(pool);
    const grants = new PostgresCustomerGrantStore(pool);
    // A partner id of its own, so other tests' rows on the shared database do not matter.
    const partnerId = `partners-panel-test-${process.pid}`;
    try {
      await app.ready();
      const made = await addKey(
        keys,
        { name: "Panel test key", partnerId },
        "2026-12-01T09:00:00.000Z",
      );
      await grants.grant(partnerId, "cust-panel-test", "2026-12-01T10:00:00.000Z");

      const refused = await app.inject({ method: "GET", url: URL_PATH, headers: CUSTOMER });
      assert.equal(refused.statusCode, 403);
      assert.equal(refused.body, JSON.stringify({ error: "reviewer role required" }));

      const response = await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER });
      assert.equal(response.statusCode, 200);
      const view = response.json() as PartnersView;
      assert.deepEqual(view.publicApi, { on: true });
      const partner = view.partners.find((entry) => entry.partnerId === partnerId);
      assert.ok(partner, "the partner is listed");
      assert.deepEqual(
        partner.keys.map((key) => [key.keyId, key.name, key.scope, key.status, key.createdAt]),
        [[made.key.keyId, "Panel test key", "runtime", "live", "2026-12-01T09:00:00.000Z"]],
      );
      assert.deepEqual(partner.customers, [
        { customerId: "cust-panel-test", grantedAt: "2026-12-01T10:00:00.000Z" },
      ]);
      // Every key on the shared database, not just this test's, must come without its hash.
      const everyKey = (await keys.list()).map((key) => ({ key, secret: made.secret }));
      assertNoKeyMaterial(response.body, everyKey);
      const url = new URL(databaseUrl!);
      assertNoSecret(response.body, [databaseUrl!, `${url.username}:${url.password}@`]);
    } finally {
      await pool.query("delete from partner_customers where partner_id = $1", [partnerId]);
      await pool.query("delete from platform_keys where partner_id = $1", [partnerId]);
      await pool.end();
      await app.close();
    }
  },
);
