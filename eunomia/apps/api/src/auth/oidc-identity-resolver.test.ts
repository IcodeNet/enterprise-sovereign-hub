import assert from "node:assert/strict";
import test from "node:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { AuthUnavailableError } from "./auth.js";
import {
  createOidcIdentityResolver,
  oidcSettingsFromEnv,
  type OidcSettings,
} from "./oidc-identity-resolver.js";

const ISSUER = "https://login.example-bank.test/tenant-a";
const AUDIENCE = "eunomia-api";
// Built through the real settings reader, so the defaults (allowed signature
// kinds, claim names, clock allowance) are the ones the service will use.
const settings: OidcSettings = oidcSettingsFromEnv({
  EUNOMIA_OIDC_ISSUER: ISSUER,
  EUNOMIA_OIDC_AUDIENCE: AUDIENCE,
  EUNOMIA_OIDC_JWKS_URL: `${ISSUER}/keys`,
})!;

/** The provider's signing key, and a stranger's key that is not published. */
const provider = await generateKeyPair("RS256");
const stranger = await generateKeyPair("RS256");
const publishedKeys = createLocalJWKSet({
  keys: [{ ...(await exportJWK(provider.publicKey)), kid: "key-1", alg: "RS256" }],
});
const resolver = createOidcIdentityResolver(settings, publishedKeys);

/** A token signed like the provider would, with overrides for each case. */
async function token(
  claims: JWTPayload = {},
  options: {
    key?: CryptoKey;
    issuer?: string;
    audience?: string;
    /** "5m" from now, or a time in seconds since 1970. */
    expires?: string | number;
  } = {},
) {
  return new SignJWT({ sub: "customer-001", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "key-1" })
    .setIssuer(options.issuer ?? ISSUER)
    .setAudience(options.audience ?? AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(options.expires ?? "5m")
    .sign(options.key ?? provider.privateKey);
}

test("a valid provider token signs the person in with their customer id and role", async () => {
  assert.deepEqual(await resolver.resolve(await token()), {
    customerId: "customer-001",
    tokenId: `oidc:${ISSUER}#customer-001`,
    role: "customer",
  });
  const reviewer = await resolver.resolve(await token({ roles: ["eunomia.reviewer"] }));
  assert.equal(reviewer?.role, "reviewer");
  const other = await resolver.resolve(await token({ roles: ["eunomia.admin"] }));
  assert.equal(other?.role, "customer", "an unrelated role is not reviewer");
});

test("expired, wrong-issuer, wrong-audience, unknown-key and unsigned tokens are refused", async () => {
  // Expired 10 minutes ago: well past the 30-second clock allowance.
  const expired = await token({}, { expires: Math.floor(Date.now() / 1000) - 600 });
  const wrongIssuer = await token({}, { issuer: "https://login.other-provider.test" });
  const wrongAudience = await token({}, { audience: "someone-elses-app" });
  const unknownKey = await token({}, { key: stranger.privateKey });
  // "alg": "none" is a token with no signature at all.
  const unsigned = [
    Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url"),
    Buffer.from(
      // exp 4102444800 is 1 January 2100, in seconds since 1970: not expired.
      JSON.stringify({ sub: "customer-001", iss: ISSUER, aud: AUDIENCE, exp: 4102444800 }),
    ).toString("base64url"),
    "",
  ].join(".");
  // Signed with a shared secret (HS256), not the provider's key pair: not on
  // the allowed list, so refused even before any key is looked at.
  const sharedSecret = await new SignJWT({ sub: "customer-001" })
    .setProtectedHeader({ alg: "HS256", kid: "key-1" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode("a-shared-secret-of-at-least-32-bytes!"));
  for (const [name, bad] of Object.entries({
    sharedSecret,
    expired,
    wrongIssuer,
    wrongAudience,
    unknownKey,
    unsigned,
    notAToken: "demo-customer-001",
  })) {
    assert.equal(await resolver.resolve(bad), null, name);
  }
});

test("a token that expired within the 30-second clock allowance is still accepted", async () => {
  const justExpired = await token({}, { expires: Math.floor(Date.now() / 1000) - 10 });
  assert.equal((await resolver.resolve(justExpired))?.customerId, "customer-001");
});

test("a token without a customer id, or without an expiry, is refused", async () => {
  const noSubject = await new SignJWT({})
    .setProtectedHeader({ alg: "RS256", kid: "key-1" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setExpirationTime("5m")
    .sign(provider.privateKey);
  const noExpiry = await new SignJWT({ sub: "customer-001" })
    .setProtectedHeader({ alg: "RS256", kid: "key-1" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .sign(provider.privateKey);
  assert.equal(await resolver.resolve(noSubject), null);
  assert.equal(await resolver.resolve(noExpiry), null);
});

test("when the provider's keys cannot be fetched, the check fails closed as unavailable", async () => {
  // Port 9 on this machine has nothing listening: the fetch is refused at once.
  const unreachable = createOidcIdentityResolver({
    ...settings,
    jwksUrl: "http://127.0.0.1:9/keys",
  });
  await assert.rejects(unreachable.resolve(await token()), AuthUnavailableError);
});

test("settings come from the environment; half a configuration is an error", () => {
  assert.equal(oidcSettingsFromEnv({}), null, "not configured: OIDC is off");
  const full = oidcSettingsFromEnv({
    EUNOMIA_OIDC_ISSUER: ISSUER,
    EUNOMIA_OIDC_AUDIENCE: AUDIENCE,
    EUNOMIA_OIDC_JWKS_URL: `${ISSUER}/keys`,
    EUNOMIA_OIDC_REVIEWER_ROLE: "bank.reviewer",
  });
  assert.deepEqual(
    [full?.customerClaim, full?.rolesClaim, full?.reviewerRole],
    ["sub", "roles", "bank.reviewer"],
  );
  // Only the two provider signature kinds; never "none" or a shared secret.
  assert.deepEqual(full?.algorithms, ["RS256", "ES256"]);
  assert.throws(
    () =>
      oidcSettingsFromEnv({
        EUNOMIA_OIDC_ISSUER: ISSUER,
        EUNOMIA_OIDC_AUDIENCE: AUDIENCE,
        EUNOMIA_OIDC_JWKS_URL: "not a url",
      }),
    /not a valid web address/,
  );
  assert.throws(
    () => oidcSettingsFromEnv({ EUNOMIA_OIDC_ISSUER: ISSUER }),
    /EUNOMIA_OIDC_AUDIENCE and EUNOMIA_OIDC_JWKS_URL/,
  );
  assert.throws(
    () =>
      oidcSettingsFromEnv({
        NODE_ENV: "production",
        EUNOMIA_OIDC_ISSUER: ISSUER,
        EUNOMIA_OIDC_AUDIENCE: AUDIENCE,
        EUNOMIA_OIDC_JWKS_URL: "http://keys.example.test",
      }),
    /https/,
  );
});
