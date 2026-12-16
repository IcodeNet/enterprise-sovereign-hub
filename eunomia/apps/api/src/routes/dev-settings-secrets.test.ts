/**
 * The Settings panel never shows a secret (E09, issue #10; doc 23, section 3,
 * item 3). Builds the real server with secret-looking settings: a database
 * address with a password, a private sign-in token list, a model key, a
 * webhook secret, a token the server never reads, and the allowed origins.
 * Then it fails if any of them, a secret's shape, or anything the
 * repository's secret scan would flag (admin/test-secret-check.ts) appears in
 * the answer, to a customer or to a reviewer.
 *
 * The sign-in token list is read once, when the sign-in code is first loaded
 * (auth/auth.ts), so this file sets the settings before it loads the server,
 * and has a file (so a process) of its own.
 *
 * The secret-looking values are made by joining pieces, so this file itself
 * does not look like it holds a secret to the repository's scan.
 *
 * Offline: no model, and the database address points at a port nobody
 * listens on, so nothing is reached.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { assertNoSecret, secretScanFindings } from "../admin/test-secret-check.js";
import { withTempDir } from "../shared/test-temp-dir.js";

// Port 9 is "discard": the address is configured, never reached.
const password = ["Zq7", "vR2kLm9", "Xw4pT8sYb3"].join("");
const databaseUrl = `postgres://eunomia_admin:${password}@127.0.0.1:9/eunomia`;
const reviewerToken = ["rev", "iewer-", "tok-", "9f3a1c7e5b2d4086"].join("");
const customerToken = ["cus", "tomer-", "tok-", "1b8e6d2c0a4f9375"].join("");
const modelKey = ["sk-", "proj-", "Aa1Bb2Cc3Dd4Ee5Ff6Gg7Hh8Ii9Jj0Kk"].join("");
const githubToken = ["gh", "p_", "abcdefghijklmnopqrstuvwxyzABCDEFGHIJ"].join("");
const webhookSecret = ["whsec", "_", "4e9d2b7a1c6f3e8d"].join("");
const origins = ["https://admin.example.test", "https://portal.example.test"];
const tokenList = JSON.stringify({
  [reviewerToken]: { customerId: "reviewer-001", role: "reviewer" },
  [customerToken]: { customerId: "customer-001", role: "customer" },
});

/** Every configured secret, and the parts of one that would give it away. */
const SECRETS = [
  databaseUrl,
  password,
  `eunomia_admin:${password}`,
  tokenList,
  reviewerToken,
  customerToken,
  modelKey,
  githubToken,
  webhookSecret,
  ...origins,
];

Object.assign(process.env, {
  EUNOMIA_DATABASE_URL: databaseUrl,
  EUNOMIA_AUTH_TOKENS_JSON: tokenList,
  OPENAI_API_KEY: modelKey,
  EUNOMIA_LANGFUSE_WEBHOOK_SECRET: webhookSecret,
  // Not read by the server; here so a dump of the environment would show it.
  GITHUB_TOKEN: githubToken,
  EUNOMIA_ALLOWED_ORIGINS: origins.join(","),
});
const { buildApp } = await import("../server.js");

test("no secret ever appears: not the database address, its password, a token, a key or an origin", async () => {
  await withTempDir("eunomia-settings-", async (dir) => {
    const app = buildApp({
      logger: false,
      devTools: true,
      // Files for the turn records, so no store tries the unreachable database at start.
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
    });
    try {
      const refused = await app.inject({
        method: "GET",
        url: "/v1/dev/settings",
        headers: { authorization: `Bearer ${customerToken}` },
      });
      assert.equal(refused.statusCode, 403);
      assert.equal(refused.body, JSON.stringify({ error: "reviewer role required" }));
      assertNoSecret(refused.body, SECRETS);

      const response = await app.inject({
        method: "GET",
        url: "/v1/dev/settings",
        headers: { authorization: `Bearer ${reviewerToken}` },
      });
      assert.equal(response.statusCode, 200, response.body);
      const view = response.json() as {
        database: unknown;
        allowedOrigins: unknown;
      };
      assert.deepEqual(view.database, { configured: true });
      assert.deepEqual(view.allowedOrigins, { count: 2 });
      assertNoSecret(response.body, SECRETS);
    } finally {
      await app.close();
    }
  });
});

test("the secret check itself catches a leaked address, token or key", () => {
  const leaked = JSON.stringify({ url: `postgres://eunomia_admin:${password}@db.example.test/e` });
  assert.throws(() => assertNoSecret(leaked, []));
  // The scanner on its own flags it too, as the repository's scan would.
  assert.ok(secretScanFindings(leaked).includes("PostgreSQLConnection"));
  assert.ok(secretScanFindings(JSON.stringify({ k: githubToken })).includes("GITHUB_TOKEN"));
  assert.throws(() => assertNoSecret(JSON.stringify({ release: reviewerToken }), SECRETS));
  assert.throws(() => assertNoSecret(JSON.stringify({ count: origins[0] }), SECRETS));
});
