import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  assertDurableStorageForProduction,
  buildApp,
  resolveAllowedCorsOrigins,
  resolveExposeGuardrailVerdict,
  resolvePolicyAuditStrictOutcomes,
} from "./server.js";
import { POLICY_AUDIT_STRICT_POLICY } from "./policy-audit/strict-policy.js";

const API_PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));

test("resolvePolicyAuditStrictOutcomes parses env values with trim and dedupe", () => {
  const outcomes = resolvePolicyAuditStrictOutcomes(
    undefined,
    " policy_denied , policy_misconfiguration , policy_denied ",
  );
  assert.deepEqual(outcomes, ["policy_denied", "policy_misconfiguration"]);
});

test("resolvePolicyAuditStrictOutcomes returns empty for missing or blank env", () => {
  assert.deepEqual(resolvePolicyAuditStrictOutcomes(undefined, undefined), []);
  assert.deepEqual(resolvePolicyAuditStrictOutcomes(undefined, "   "), []);
});

test("resolvePolicyAuditStrictOutcomes fails fast on unknown env outcome tokens", () => {
  assert.throws(
    () => resolvePolicyAuditStrictOutcomes(undefined, "policy_denieds"),
    /Invalid EUNOMIA_POLICY_AUDIT_STRICT_OUTCOMES values/i,
  );
});

test("resolvePolicyAuditStrictOutcomes rejects outcomes that are not strict-compatible and includes policy metadata", () => {
  assert.throws(
    () => resolvePolicyAuditStrictOutcomes(undefined, "approval_checkpoint"),
    new RegExp(`${POLICY_AUDIT_STRICT_POLICY.policyId}@${POLICY_AUDIT_STRICT_POLICY.version}`),
  );
});

test("resolvePolicyAuditStrictOutcomes lets BuildAppOptions override env", () => {
  const outcomes = resolvePolicyAuditStrictOutcomes(["policy_denied"], "policy_misconfiguration");
  assert.deepEqual(outcomes, ["policy_denied"]);
});

test("resolveAllowedCorsOrigins returns localhost default only in NODE_ENV=test", () => {
  assert.deepEqual(resolveAllowedCorsOrigins(undefined, undefined, "test"), [
    "http://localhost:3000",
  ]);
  assert.deepEqual(resolveAllowedCorsOrigins(undefined, "   ", "test"), ["http://localhost:3000"]);
});

test("resolveAllowedCorsOrigins fails when unset outside tests", () => {
  assert.throws(
    () => resolveAllowedCorsOrigins(undefined, undefined, "production"),
    /Missing EUNOMIA_ALLOWED_ORIGINS/i,
  );
  assert.throws(
    () => resolveAllowedCorsOrigins(undefined, "   ", "development"),
    /Missing EUNOMIA_ALLOWED_ORIGINS/i,
  );
});

test("resolveAllowedCorsOrigins parses env CSV and normalizes origins", () => {
  const origins = resolveAllowedCorsOrigins(
    undefined,
    " http://localhost:3000/ , https://demo.example.com , http://localhost:3000 ",
  );
  assert.deepEqual(origins, ["http://localhost:3000", "https://demo.example.com"]);
});

test("resolveAllowedCorsOrigins rejects origins that include paths", () => {
  assert.throws(
    () => resolveAllowedCorsOrigins(undefined, "http://localhost:3000/chat"),
    /origin only \(no path\/query\/hash\)/i,
  );
});

test("resolveAllowedCorsOrigins rejects non-http schemes", () => {
  assert.throws(
    () => resolveAllowedCorsOrigins(undefined, "file://localhost/tmp"),
    /only supports http\/https origins/i,
  );
});

test("resolveAllowedCorsOrigins lets BuildAppOptions override env", () => {
  const origins = resolveAllowedCorsOrigins(
    ["https://review.example.com"],
    "http://localhost:3000",
  );
  assert.deepEqual(origins, ["https://review.example.com"]);
});

test("resolveExposeGuardrailVerdict defaults to false when unset", () => {
  assert.equal(resolveExposeGuardrailVerdict(undefined, undefined), false);
  assert.equal(resolveExposeGuardrailVerdict(undefined, "   "), false);
});

test("resolveExposeGuardrailVerdict parses explicit boolean env values", () => {
  assert.equal(resolveExposeGuardrailVerdict(undefined, "true"), true);
  assert.equal(resolveExposeGuardrailVerdict(undefined, "1"), true);
  assert.equal(resolveExposeGuardrailVerdict(undefined, "yes"), true);
  assert.equal(resolveExposeGuardrailVerdict(undefined, "false"), false);
  assert.equal(resolveExposeGuardrailVerdict(undefined, "0"), false);
  assert.equal(resolveExposeGuardrailVerdict(undefined, "no"), false);
});

test("resolveExposeGuardrailVerdict rejects invalid env values", () => {
  assert.throws(
    () => resolveExposeGuardrailVerdict(undefined, "sometimes"),
    /Invalid EUNOMIA_EXPOSE_GUARDRAIL_VERDICT value/i,
  );
});

test("resolveExposeGuardrailVerdict lets BuildAppOptions override env", () => {
  assert.equal(resolveExposeGuardrailVerdict(true, "false"), true);
  assert.equal(resolveExposeGuardrailVerdict(false, "true"), false);
});

test("buildApp fails startup when strict outcomes env is invalid", () => {
  const previous = process.env.EUNOMIA_POLICY_AUDIT_STRICT_OUTCOMES;
  process.env.EUNOMIA_POLICY_AUDIT_STRICT_OUTCOMES = "approval_checkpoint";

  try {
    assert.throws(() => buildApp(), /not strict-compatible/i);
  } finally {
    if (previous === undefined) {
      delete process.env.EUNOMIA_POLICY_AUDIT_STRICT_OUTCOMES;
    } else {
      process.env.EUNOMIA_POLICY_AUDIT_STRICT_OUTCOMES = previous;
    }
  }
});

test("buildApp fails startup when EUNOMIA_ALLOWED_ORIGINS includes invalid tokens", () => {
  const previous = process.env.EUNOMIA_ALLOWED_ORIGINS;
  process.env.EUNOMIA_ALLOWED_ORIGINS = "http://localhost:3000/chat";

  try {
    assert.throws(() => buildApp(), /origin only/i);
  } finally {
    if (previous === undefined) {
      delete process.env.EUNOMIA_ALLOWED_ORIGINS;
    } else {
      process.env.EUNOMIA_ALLOWED_ORIGINS = previous;
    }
  }
});

test("buildApp fails startup when EUNOMIA_ALLOWED_ORIGINS is missing outside tests", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "-e",
      'const run = async () => { const { buildApp } = await import("./src/server.ts"); const app = buildApp(); await app.close(); }; run().catch((error) => { console.error(error); process.exit(1); });',
    ],
    {
      cwd: API_PACKAGE_ROOT,
      env: {
        ...process.env,
        NODE_ENV: "production",
        EUNOMIA_ALLOWED_ORIGINS: "",
        // A private token: production refuses the published demo tokens.
        EUNOMIA_AUTH_TOKENS_JSON:
          '{"private-test-token":{"customerId":"customer-001","role":"customer"}}',
      },
      encoding: "utf-8",
    },
  );

  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /Missing EUNOMIA_ALLOWED_ORIGINS/i);
});

test("buildApp fails startup when auth token map is missing outside tests", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "-e",
      'const run = async () => { const { buildApp } = await import("./src/server.ts"); const app = buildApp(); await app.close(); }; run().catch((error) => { console.error(error); process.exit(1); });',
    ],
    {
      cwd: API_PACKAGE_ROOT,
      env: {
        ...process.env,
        NODE_ENV: "production",
        EUNOMIA_AUTH_TOKENS_JSON: "",
        EUNOMIA_DEMO_TOKENS: "",
      },
      encoding: "utf-8",
    },
  );

  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /Missing auth token map/i);
});

test("buildApp allows demo-token fallback only in NODE_ENV=test", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "-e",
      'const run = async () => { const { buildApp } = await import("./src/server.ts"); const app = buildApp(); await app.close(); }; run().catch((error) => { console.error(error); process.exit(1); });',
    ],
    {
      cwd: API_PACKAGE_ROOT,
      env: {
        ...process.env,
        NODE_ENV: "test",
        EUNOMIA_AUTH_TOKENS_JSON: "",
        EUNOMIA_DEMO_TOKENS: "",
      },
      encoding: "utf-8",
    },
  );

  assert.equal(result.status, 0);
});

test("CORS preflight allows a configured origin", async () => {
  const app = buildApp({ allowedCorsOrigins: ["https://app.example.com"] });

  try {
    const response = await app.inject({
      method: "OPTIONS",
      url: "/v1/realtime/stream",
      headers: {
        origin: "https://app.example.com",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization",
      },
    });

    assert.equal(response.statusCode, 204);
    assert.equal(response.headers["access-control-allow-origin"], "https://app.example.com");
  } finally {
    await app.close();
  }
});

test("CORS preflight does not allow an unconfigured origin", async () => {
  const app = buildApp({ allowedCorsOrigins: ["https://app.example.com"] });

  try {
    const response = await app.inject({
      method: "OPTIONS",
      url: "/v1/realtime/stream",
      headers: {
        origin: "https://evil.example.com",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization",
      },
    });

    assert.equal(response.statusCode, 404);
    assert.equal(response.headers["access-control-allow-origin"], undefined);
  } finally {
    await app.close();
  }
});

test("default CORS allowlist includes localhost:3000 in NODE_ENV=test", async () => {
  const app = buildApp();

  try {
    const response = await app.inject({
      method: "OPTIONS",
      url: "/v1/realtime/stream",
      headers: {
        origin: "http://localhost:3000",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization",
      },
    });

    assert.equal(response.statusCode, 204);
    assert.equal(response.headers["access-control-allow-origin"], "http://localhost:3000");
  } finally {
    await app.close();
  }
});

test("production refuses to start without EUNOMIA_DATABASE_URL, so records never fall back to local files", () => {
  assert.throws(
    () => assertDurableStorageForProduction({ NODE_ENV: "production" }),
    /EUNOMIA_DATABASE_URL is not set/,
  );
  assert.throws(
    () => assertDurableStorageForProduction({ NODE_ENV: "production", EUNOMIA_DATABASE_URL: "  " }),
    /EUNOMIA_DATABASE_URL is not set/,
  );
});

test("production starts with a database address, or when file stores are allowed on purpose", () => {
  assert.equal(
    assertDurableStorageForProduction({
      NODE_ENV: "production",
      EUNOMIA_DATABASE_URL: "postgres://eunomia@db:5432/eunomia",
    }),
    "database",
  );
  assert.equal(
    assertDurableStorageForProduction({ NODE_ENV: "production", EUNOMIA_ALLOW_FILE_STORES: "on" }),
    "files allowed",
  );
  // Only the exact word "on" allows it: a typo or another spelling must not quietly allow files.
  for (const value of ["yes", "ON", " on ", "On", "true", "1"]) {
    assert.throws(
      () =>
        assertDurableStorageForProduction({
          NODE_ENV: "production",
          EUNOMIA_ALLOW_FILE_STORES: value,
        }),
      /EUNOMIA_DATABASE_URL is not set/,
      `EUNOMIA_ALLOW_FILE_STORES=${JSON.stringify(value)} must not allow files`,
    );
  }
});

test("outside production the database stays optional", () => {
  assert.equal(assertDurableStorageForProduction({ NODE_ENV: "development" }), "not production");
  assert.equal(assertDurableStorageForProduction({ NODE_ENV: "test" }), "not production");
  assert.equal(assertDurableStorageForProduction({}), "not production");
});

test("buildApp fails startup in production when EUNOMIA_DATABASE_URL is missing", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "-e",
      'const run = async () => { const { buildApp } = await import("./src/server.ts"); const app = buildApp(); await app.close(); }; run().catch((error) => { console.error(error); process.exit(1); });',
    ],
    {
      cwd: API_PACKAGE_ROOT,
      env: {
        ...process.env,
        NODE_ENV: "production",
        EUNOMIA_DATABASE_URL: "",
        EUNOMIA_ALLOW_FILE_STORES: "",
        EUNOMIA_ALLOWED_ORIGINS: "http://localhost:3000",
        // A private token: production refuses the published demo tokens.
        EUNOMIA_AUTH_TOKENS_JSON:
          '{"private-test-token":{"customerId":"customer-001","role":"customer"}}',
      },
      encoding: "utf-8",
    },
  );

  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /EUNOMIA_DATABASE_URL is not set/);
});
