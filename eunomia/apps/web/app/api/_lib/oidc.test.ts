import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { GET as callbackGet } from "../auth/callback/route";
import { GET as sessionGet } from "../auth/session/route";
import { GET as signInGet } from "../auth/sign-in/route";
import { POST as signOutPost } from "../auth/sign-out/route";
import {
  WebOidcConfigError,
  resetProviderConfigurationCache,
  safeReturnTo,
  webOidcSettingsFromEnv,
} from "./oidc";
import { cookieHeaderFrom, startFakeProvider, type FakeProvider } from "./test-provider";

const SECRET = "0123456789abcdef0123456789abcdef-secret";
const REDIRECT = "http://localhost:3000/api/auth/callback";
const WEB = "http://localhost:3000";
const ENV_NAMES = [
  "EUNOMIA_WEB_OIDC_ISSUER",
  "EUNOMIA_WEB_OIDC_CLIENT_ID",
  "EUNOMIA_WEB_OIDC_CLIENT_SECRET",
  "EUNOMIA_WEB_OIDC_REDIRECT_URI",
  "EUNOMIA_WEB_SESSION_SECRET",
  "EUNOMIA_WEB_SESSION_MAX_HOURS",
  "EUNOMIA_WEB_OIDC_SCOPE",
];

test.afterEach(() => {
  for (const name of ENV_NAMES) delete process.env[name];
  resetProviderConfigurationCache();
});

function switchOn(provider: FakeProvider, extra: Record<string, string> = {}) {
  Object.assign(process.env, {
    EUNOMIA_WEB_OIDC_ISSUER: provider.issuer,
    EUNOMIA_WEB_OIDC_CLIENT_ID: provider.clientId,
    EUNOMIA_WEB_OIDC_REDIRECT_URI: REDIRECT,
    EUNOMIA_WEB_SESSION_SECRET: SECRET,
    ...extra,
  });
}

const full = {
  EUNOMIA_WEB_OIDC_ISSUER: "https://idp.example",
  EUNOMIA_WEB_OIDC_CLIENT_ID: "eunomia-web",
  EUNOMIA_WEB_OIDC_REDIRECT_URI: "https://web.example/api/auth/callback",
  EUNOMIA_WEB_SESSION_SECRET: SECRET,
};

test("settings: nothing set means sign-in is off", () => {
  assert.equal(webOidcSettingsFromEnv({}), null);
  assert.equal(webOidcSettingsFromEnv({ EUNOMIA_WEB_OIDC_SCOPE: "openid" }), null);
});

test("settings: all four set means on, with the default scope and no client secret", () => {
  const settings = webOidcSettingsFromEnv(full);
  assert.equal(settings?.issuer, "https://idp.example");
  assert.equal(settings?.scope, "openid profile offline_access");
  assert.equal(settings?.clientSecret, undefined);
  const custom = webOidcSettingsFromEnv({
    ...full,
    EUNOMIA_WEB_OIDC_CLIENT_SECRET: "s3",
    EUNOMIA_WEB_OIDC_SCOPE: "openid",
  });
  assert.equal(custom?.clientSecret, "s3");
  assert.equal(custom?.scope, "openid");
});

test("settings: a partial setup is a clear error naming what is missing", () => {
  const { EUNOMIA_WEB_SESSION_SECRET: _omitted, ...withoutSecret } = full;
  assert.throws(
    () => webOidcSettingsFromEnv(withoutSecret),
    (error: Error) =>
      error instanceof WebOidcConfigError && error.message.includes("EUNOMIA_WEB_SESSION_SECRET"),
  );
  assert.throws(
    () => webOidcSettingsFromEnv({ EUNOMIA_WEB_OIDC_ISSUER: "https://idp.example" }),
    /half configured/,
  );
  assert.throws(
    () => webOidcSettingsFromEnv({ EUNOMIA_WEB_OIDC_CLIENT_SECRET: "x" }),
    /half configured/,
  );
});

test("settings: a session secret under 32 bytes, or a bad address, is an error", () => {
  assert.throws(
    () => webOidcSettingsFromEnv({ ...full, EUNOMIA_WEB_SESSION_SECRET: "too-short" }),
    /at least 32 bytes/,
  );
  assert.throws(
    () => webOidcSettingsFromEnv({ ...full, EUNOMIA_WEB_OIDC_ISSUER: "nope" }),
    /ISSUER/,
  );
  assert.throws(
    () => webOidcSettingsFromEnv({ ...full, EUNOMIA_WEB_OIDC_REDIRECT_URI: "nope" }),
    /REDIRECT_URI/,
  );
});

test("returnTo accepts a path on this site and rejects other places", () => {
  assert.equal(safeReturnTo("/chat?x=1#top"), "/chat?x=1#top");
  assert.equal(safeReturnTo("/"), "/");
  for (const bad of [
    "/.//evil.example/phish",
    "/..//evil.example",
    "/%2e//evil.example",
    "/a/..//evil.example",
    "/a/%2e%2e//evil.example",
    "https://evil.example",
    "//evil.example",
    "///evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "evil.example",
    "",
    null,
  ]) {
    assert.equal(safeReturnTo(bad), null, String(bad));
  }
});

test("the auth routes answer 404 when sign-in is off, and the session route says so", async () => {
  assert.equal((await signInGet(new Request(`${WEB}/api/auth/sign-in`))).status, 404);
  assert.equal((await callbackGet(new Request(`${WEB}/api/auth/callback`))).status, 404);
  assert.equal(
    (await signOutPost(new Request(`${WEB}/api/auth/sign-out`, { method: "POST" }))).status,
    404,
  );
  const response = await sessionGet(new Request(`${WEB}/api/auth/session`));
  assert.deepEqual(await response.json(), { signInEnabled: false, signedIn: false });
});

test("sign-in redirects to the provider with a PKCE challenge, state and the callback address", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    const response = await signInGet(new Request(`${WEB}/api/auth/sign-in?returnTo=/chat`));
    assert.equal(response.status, 303);
    const location = new URL(response.headers.get("location") ?? "");
    assert.equal(location.origin + location.pathname, `${provider.issuer}/authorize`);
    const params = location.searchParams;
    assert.equal(params.get("response_type"), "code");
    assert.equal(params.get("client_id"), provider.clientId);
    assert.equal(params.get("redirect_uri"), REDIRECT);
    assert.equal(params.get("scope"), "openid profile offline_access");
    assert.equal(params.get("code_challenge_method"), "S256");
    assert.match(params.get("code_challenge") ?? "", /^[A-Za-z0-9_-]{43}$/);
    assert.ok((params.get("state") ?? "").length >= 16);
    const cookie = response.headers.get("set-cookie") ?? "";
    assert.match(cookie, /^eunomia_signin=v1\./);
    assert.ok(
      cookie.includes("HttpOnly") &&
        cookie.includes("SameSite=Lax") &&
        cookie.includes("Max-Age=600"),
    );
  } finally {
    await provider.close();
  }
});

test("sign-in refuses a returnTo that leaves the site", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    for (const bad of [
      "https://evil.example",
      "//evil.example",
      "/.//evil.example/phish",
      "/a/%2e%2e//evil.example",
    ]) {
      const response = await signInGet(
        new Request(`${WEB}/api/auth/sign-in?returnTo=${encodeURIComponent(bad)}`),
      );
      assert.equal(response.status, 400, bad);
      assert.equal(response.headers.get("location"), null);
      assert.equal(response.headers.get("set-cookie"), null);
    }
  } finally {
    await provider.close();
  }
});

async function startSignIn(provider: FakeProvider, returnTo = "/chat") {
  const response = await signInGet(
    new Request(`${WEB}/api/auth/sign-in?returnTo=${encodeURIComponent(returnTo)}`),
  );
  const location = new URL(response.headers.get("location") ?? "");
  return {
    cookie: cookieHeaderFrom([response.headers.get("set-cookie") ?? ""]),
    state: location.searchParams.get("state") ?? "",
    challenge: location.searchParams.get("code_challenge") ?? "",
  };
}

const callbackRequest = (cookie: string, query: string) =>
  new Request(`${WEB}/api/auth/callback?${query}`, { headers: { cookie } });

test("callback with the wrong state gives 400 and no session", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    const { cookie } = await startSignIn(provider);
    const response = await callbackGet(callbackRequest(cookie, "code=good-code&state=forged"));
    assert.equal(response.status, 400);
    assert.equal(provider.tokenRequests.length, 0, "the provider was not asked for tokens");
    const cookies = response.headers.getSetCookie();
    assert.ok(!cookies.some((line) => line.startsWith("eunomia_session")));
    assert.ok(
      cookies.some((line) => line.startsWith("eunomia_signin=;") && line.includes("Max-Age=0")),
    );
  } finally {
    await provider.close();
  }
});

test("callback without the sign-in cookie gives 400", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    const response = await callbackGet(callbackRequest("", "code=good-code&state=x"));
    assert.equal(response.status, 400);
  } finally {
    await provider.close();
  }
});

test("a good callback sets an HttpOnly session cookie, and the session route shows the subject but not the token", async () => {
  const provider = await startFakeProvider({ endSession: true, name: "Alex Morgan" });
  try {
    switchOn(provider);
    const { cookie, state, challenge } = await startSignIn(provider, "/chat?tab=2");
    const response = await callbackGet(callbackRequest(cookie, `code=good-code&state=${state}`));
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/chat?tab=2");

    // The provider got the PKCE secret that matches the challenge it was sent.
    const verifier = provider.tokenRequests[0].get("code_verifier") ?? "";
    assert.equal(createHash("sha256").update(verifier).digest("base64url"), challenge);

    const cookies = response.headers.getSetCookie();
    const sessionLine = cookies.find((line) => line.startsWith("eunomia_session="));
    assert.ok(sessionLine?.includes("HttpOnly") && sessionLine.includes("SameSite=Lax"));
    assert.ok(!sessionLine?.includes("access-token-abc"), "the token is encrypted");
    assert.ok(
      cookies.some((line) => line.startsWith("eunomia_signin=;")),
      "round-trip cookie cleared",
    );

    const session = await sessionGet(
      new Request(`${WEB}/api/auth/session`, { headers: { cookie: cookieHeaderFrom(cookies) } }),
    );
    const text = await session.text();
    const body = JSON.parse(text);
    assert.equal(body.signedIn, true);
    assert.equal(body.subject, "person-123");
    assert.equal(body.name, "Alex Morgan");
    assert.ok(typeof body.expiresAt === "number");
    assert.ok(!text.includes("access-token-abc") && !text.includes("refresh-token-xyz"));

    const signedOut = await sessionGet(new Request(`${WEB}/api/auth/session`));
    assert.deepEqual(await signedOut.json(), { signInEnabled: true, signedIn: false });
  } finally {
    await provider.close();
  }
});

test("a big token set is split across cookies and still signs in", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    provider.tokenOverrides.access_token = "a".repeat(5000);
    const { cookie, state } = await startSignIn(provider);
    const response = await callbackGet(callbackRequest(cookie, `code=good-code&state=${state}`));
    const cookies = response.headers.getSetCookie();
    assert.ok(cookies.some((line) => line.startsWith("eunomia_session.1=")));
    const session = await sessionGet(
      new Request(`${WEB}/api/auth/session`, { headers: { cookie: cookieHeaderFrom(cookies) } }),
    );
    assert.equal((await session.json()).signedIn, true);
  } finally {
    await provider.close();
  }
});

test("a refused code gives 502 and no session", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    const { cookie, state } = await startSignIn(provider);
    const response = await callbackGet(callbackRequest(cookie, `code=bad-code&state=${state}`));
    assert.equal(response.status, 502);
    assert.ok(!response.headers.getSetCookie().some((line) => line.startsWith("eunomia_session")));
  } finally {
    await provider.close();
  }
});

test("a client secret is sent to the provider when one is set", async () => {
  const provider = await startFakeProvider({ clientSecret: "client-secret-1" });
  try {
    switchOn(provider, { EUNOMIA_WEB_OIDC_CLIENT_SECRET: "client-secret-1" });
    const { cookie, state } = await startSignIn(provider);
    const response = await callbackGet(callbackRequest(cookie, `code=good-code&state=${state}`));
    assert.equal(response.status, 303);
    assert.equal(provider.tokenRequests[0].get("client_secret"), "client-secret-1");
  } finally {
    await provider.close();
  }
});

test("sign-out clears the session and goes to the provider's end-session address when it has one", async () => {
  const provider = await startFakeProvider({ endSession: true });
  try {
    switchOn(provider);
    const { cookie, state } = await startSignIn(provider);
    const done = await callbackGet(callbackRequest(cookie, `code=good-code&state=${state}`));
    const jar = cookieHeaderFrom(done.headers.getSetCookie());
    const response = await signOutPost(
      new Request(`${WEB}/api/auth/sign-out`, {
        method: "POST",
        headers: { cookie: jar, origin: WEB },
      }),
    );
    assert.equal(response.status, 303);
    const location = new URL(response.headers.get("location") ?? "");
    assert.equal(location.origin + location.pathname, `${provider.issuer}/logout`);
    assert.equal(location.searchParams.get("client_id"), provider.clientId);
    assert.equal(location.searchParams.get("post_logout_redirect_uri"), `${WEB}/`);
    assert.equal(cookieHeaderFrom(response.headers.getSetCookie()), "");
    assert.ok(response.headers.getSetCookie().some((line) => line.startsWith("eunomia_session=;")));
  } finally {
    await provider.close();
  }
});

test("sign-out goes home when the provider has no end-session address, and refuses another site", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    const ok = await signOutPost(
      new Request(`${WEB}/api/auth/sign-out`, { method: "POST", headers: { origin: WEB } }),
    );
    assert.equal(ok.status, 303);
    assert.equal(ok.headers.get("location"), "/");
    const crossSite = await signOutPost(
      new Request(`${WEB}/api/auth/sign-out`, {
        method: "POST",
        headers: { origin: "https://evil.example" },
      }),
    );
    assert.equal(crossSite.status, 403);
    assert.equal(crossSite.headers.get("set-cookie"), null);
  } finally {
    await provider.close();
  }
});

test("a half-configured web app answers the auth routes with a clear 500", async () => {
  process.env.EUNOMIA_WEB_OIDC_ISSUER = "https://idp.example";
  const response = await signInGet(new Request(`${WEB}/api/auth/sign-in`));
  assert.equal(response.status, 500);
  assert.match((await response.json()).error, /half configured/);
});

test("settings: the previous session secret is optional, read-only, and must be long enough", () => {
  assert.equal(webOidcSettingsFromEnv(full)?.previousSessionSecret, undefined);
  const older = "fedcba9876543210fedcba9876543210-older";
  assert.equal(
    webOidcSettingsFromEnv({ ...full, EUNOMIA_WEB_SESSION_SECRET_PREVIOUS: older })
      ?.previousSessionSecret,
    older,
  );
  assert.throws(
    () => webOidcSettingsFromEnv({ ...full, EUNOMIA_WEB_SESSION_SECRET_PREVIOUS: "short" }),
    WebOidcConfigError,
  );
});

test("settings: the longest sign-in is 12 hours by default, and a bad value is refused", () => {
  assert.equal(webOidcSettingsFromEnv(full)?.sessionMaxSeconds, 12 * 3600);
  assert.equal(
    webOidcSettingsFromEnv({ ...full, EUNOMIA_WEB_SESSION_MAX_HOURS: "0.5" })?.sessionMaxSeconds,
    1800,
  );
  for (const bad of ["0", "-1", "abc", "721"]) {
    assert.throws(
      () => webOidcSettingsFromEnv({ ...full, EUNOMIA_WEB_SESSION_MAX_HOURS: bad }),
      WebOidcConfigError,
      bad,
    );
  }
});
