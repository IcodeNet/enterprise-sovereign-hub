import assert from "node:assert/strict";
import test from "node:test";
import { identityResolverFromEnv } from "./auth.js";
import { DEMO_AUTH_TOKENS_JSON } from "./demo-tokens.js";

const oidc = {
  EUNOMIA_OIDC_ISSUER: "https://login.example-bank.test/tenant-a",
  EUNOMIA_OIDC_AUDIENCE: "eunomia-api",
  EUNOMIA_OIDC_JWKS_URL: "https://login.example-bank.test/tenant-a/keys",
};
/** A token list with only private tokens: none of them is published in the repository. */
const privateTokens = JSON.stringify({
  "a-long-private-token-from-a-vault": { customerId: "customer-101", role: "customer" },
});

test("organisation sign-in (OIDC) is used when configured, and the token list is then ignored", async () => {
  const chosen = identityResolverFromEnv({
    NODE_ENV: "production",
    ...oidc,
    // Even published demo tokens don't stop start-up: the list isn't used.
    EUNOMIA_AUTH_TOKENS_JSON: DEMO_AUTH_TOKENS_JSON,
  });
  assert.equal(chosen.method, "oidc");
  // A demo token is not a provider-signed token, so it no longer signs anyone in.
  assert.equal(await chosen.resolver.resolve("demo-customer-001"), null);
});

test("in production, the published demo tokens stop start-up unless allowed on purpose", async () => {
  assert.throws(
    () =>
      identityResolverFromEnv({
        NODE_ENV: "production",
        EUNOMIA_AUTH_TOKENS_JSON: DEMO_AUTH_TOKENS_JSON,
      }),
    /demo token\(s\) published in this repository .*demo-customer-001/,
  );
  // Exactly "on"; "true" or "ON" do not count.
  assert.throws(() =>
    identityResolverFromEnv({
      NODE_ENV: "production",
      EUNOMIA_AUTH_TOKENS_JSON: DEMO_AUTH_TOKENS_JSON,
      EUNOMIA_ALLOW_DEMO_SIGN_IN: "true",
    }),
  );
  const showcase = identityResolverFromEnv({
    NODE_ENV: "production",
    EUNOMIA_AUTH_TOKENS_JSON: DEMO_AUTH_TOKENS_JSON,
    EUNOMIA_ALLOW_DEMO_SIGN_IN: "on",
  });
  assert.equal((await showcase.resolver.resolve("demo-customer-001"))?.customerId, "customer-001");
});

test("in production, the legacy EUNOMIA_DEMO_TOKENS setting is checked the same way", () => {
  assert.throws(
    () =>
      identityResolverFromEnv({
        NODE_ENV: "production",
        EUNOMIA_DEMO_TOKENS: DEMO_AUTH_TOKENS_JSON,
      }),
    /demo token\(s\) published in this repository/,
  );
});

test("in production, a list of private tokens still works", async () => {
  const chosen = identityResolverFromEnv({
    NODE_ENV: "production",
    EUNOMIA_AUTH_TOKENS_JSON: privateTokens,
  });
  assert.equal(chosen.method, "token list");
  assert.equal(
    (await chosen.resolver.resolve("a-long-private-token-from-a-vault"))?.customerId,
    "customer-101",
  );
  assert.equal(await chosen.resolver.resolve("demo-customer-001"), null);
});

test("outside production the demo tokens keep working, and half an OIDC setup is an error", async () => {
  const dev = identityResolverFromEnv({
    NODE_ENV: "development",
    EUNOMIA_AUTH_TOKENS_JSON: DEMO_AUTH_TOKENS_JSON,
  });
  assert.equal((await dev.resolver.resolve("demo-reviewer-001"))?.role, "reviewer");
  assert.throws(
    () =>
      identityResolverFromEnv({
        NODE_ENV: "development",
        EUNOMIA_OIDC_ISSUER: oidc.EUNOMIA_OIDC_ISSUER,
      }),
    /half configured/,
  );
});
