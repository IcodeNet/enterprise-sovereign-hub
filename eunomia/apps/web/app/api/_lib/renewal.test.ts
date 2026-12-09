import assert from "node:assert/strict";
import test from "node:test";
import { GET as sessionGet } from "../auth/session/route";
import { GET as profilesGet } from "../profiles/route";
import { GET as streamGet } from "../realtime/stream/route";
import { resetProviderConfigurationCache } from "./oidc";
import { resetRenewals } from "./renewal";
import { readSession, sessionCookieHeaders, type Session } from "./session";
import { cookieHeaderFrom, startFakeProvider, type FakeProvider } from "./test-provider";

const ORIGINAL_FETCH = globalThis.fetch;
const SECRET = "0123456789abcdef0123456789abcdef-secret";
const OLD_SECRET = "fedcba9876543210fedcba9876543210-older";
const WEB = "http://localhost:3000";
const API = "http://api.test";
const ENV_NAMES = [
  "EUNOMIA_WEB_OIDC_ISSUER",
  "EUNOMIA_WEB_OIDC_CLIENT_ID",
  "EUNOMIA_WEB_OIDC_REDIRECT_URI",
  "EUNOMIA_WEB_SESSION_SECRET",
  "EUNOMIA_WEB_SESSION_SECRET_PREVIOUS",
  "EUNOMIA_API_URL",
];

test.afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  for (const name of ENV_NAMES) delete process.env[name];
  resetProviderConfigurationCache();
  resetRenewals();
});

/** Calls to the API are recorded and answered; calls to the fake provider go through for real. */
function stubApi(): string[] {
  const tokens: string[] = [];
  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    if (!String(input).startsWith(API)) return ORIGINAL_FETCH(input, init);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    tokens.push(headers.authorization ?? "");
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return tokens;
}

function switchOn(provider: FakeProvider, extra: Record<string, string> = {}) {
  Object.assign(process.env, {
    EUNOMIA_WEB_OIDC_ISSUER: provider.issuer,
    EUNOMIA_WEB_OIDC_CLIENT_ID: provider.clientId,
    EUNOMIA_WEB_OIDC_REDIRECT_URI: `${WEB}/api/auth/callback`,
    EUNOMIA_WEB_SESSION_SECRET: SECRET,
    EUNOMIA_API_URL: API,
    ...extra,
  });
}

const now = () => Math.floor(Date.now() / 1000);

function cookieFor(overrides: Partial<Session> = {}, secret = SECRET): string {
  const session: Session = {
    accessToken: "old-access-token",
    refreshToken: "refresh-token-xyz",
    expiresAt: now() - 10,
    subject: "person-123",
    ...overrides,
  };
  return cookieHeaderFrom(sessionCookieHeaders(new Request(`${WEB}/`), session, secret));
}

const call = (path: string, cookie: string) =>
  new Request(`${WEB}/api/${path}`, { headers: { cookie } });

const setCookies = (response: Response) => response.headers.getSetCookie();

function expired(response: Response) {
  return setCookies(response).every((line) => line.includes("Max-Age=0"));
}

test("renewal: an expired token is renewed, the new session is stored and the new token is forwarded", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    const seen = stubApi();
    const response = await profilesGet(call("profiles", cookieFor()));
    assert.equal(response.status, 200);
    assert.deepEqual(seen, ["Bearer renewed-access-1"]);
    assert.equal(provider.tokenRequests.length, 1);
    assert.equal(provider.tokenRequests[0].get("grant_type"), "refresh_token");
    assert.equal(provider.tokenRequests[0].get("refresh_token"), "refresh-token-xyz");

    const next = readSession(call("profiles", cookieHeaderFrom(setCookies(response))), SECRET);
    assert.equal(next?.accessToken, "renewed-access-1");
    assert.equal(next?.refreshToken, "refresh-token-1");
    assert.equal(next?.subject, "person-123");
    assert.ok((next?.expiresAt ?? 0) > now() + 3000);
  } finally {
    await provider.close();
  }
});

test("renewal: a token with under a minute left is renewed, one with more is not", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    const seen = stubApi();
    await profilesGet(call("profiles", cookieFor({ expiresAt: now() + 30 })));
    assert.deepEqual(seen, ["Bearer renewed-access-1"]);
    seen.length = 0;
    const fresh = await profilesGet(call("profiles", cookieFor({ expiresAt: now() + 120 })));
    assert.deepEqual(seen, ["Bearer old-access-token"]);
    assert.deepEqual(setCookies(fresh), []);
    assert.equal(provider.tokenRequests.length, 1);
  } finally {
    await provider.close();
  }
});

test("renewal: the realtime stream gets the new cookie on its answer", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    const seen = stubApi();
    const response = await streamGet(call("realtime/stream", cookieFor()));
    assert.equal(response.status, 200);
    assert.deepEqual(seen, ["Bearer renewed-access-1"]);
    assert.ok(setCookies(response).some((line) => line.startsWith("eunomia_session=")));
  } finally {
    await provider.close();
  }
});

test("renewal: expired with no refresh token gives 401, clears the session, and does not call the API", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    const seen = stubApi();
    const response = await profilesGet(call("profiles", cookieFor({ refreshToken: undefined })));
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "not signed in" });
    assert.ok(setCookies(response).length > 0 && expired(response));
    assert.equal(seen.length, 0);
    assert.equal(provider.tokenRequests.length, 0);
  } finally {
    await provider.close();
  }
});

test("renewal: a refusal gives 401, clears the session, and does not call the API", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    provider.refreshMode = "refuse";
    const seen = stubApi();
    const response = await profilesGet(call("profiles", cookieFor()));
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "not signed in" });
    assert.ok(setCookies(response).length > 0 && expired(response));
    assert.equal(seen.length, 0);
    assert.equal(provider.tokenRequests.length, 1);
  } finally {
    await provider.close();
  }
});

test("renewal: a provider that is down (503, or not reachable at all) gives 401 and no API call", async () => {
  const provider = await startFakeProvider();
  const warn = console.warn;
  const logged: string[] = [];
  console.warn = (message: string) => logged.push(message);
  try {
    switchOn(provider);
    const seen = stubApi();
    provider.refreshMode = "down";
    const busy = await profilesGet(call("profiles", cookieFor()));
    assert.equal(busy.status, 401);
    assert.ok(expired(busy));
    resetRenewals();
    resetProviderConfigurationCache();
    await provider.close();
    const gone = await profilesGet(call("profiles", cookieFor()));
    assert.equal(gone.status, 401);
    assert.ok(expired(gone));
    assert.equal(seen.length, 0);
    assert.equal(logged.length, 2);
    assert.match(logged[0], /could not be reached/);
    assert.doesNotMatch(logged.join(" "), /refresh-token|old-access/);
  } finally {
    console.warn = warn;
    await provider.close();
  }
});

test("renewal: requests that need it together cause exactly one refresh, and a late one reuses the result", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    provider.refreshDelayMs = 150;
    const seen = stubApi();
    const cookie = cookieFor();
    const [a, b] = await Promise.all([
      profilesGet(call("profiles", cookie)),
      profilesGet(call("profiles", cookie)),
    ]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(provider.tokenRequests.length, 1);
    assert.deepEqual(seen, ["Bearer renewed-access-1", "Bearer renewed-access-1"]);
    // The browser still holds the old cookie: the provider would now refuse its refresh token.
    const late = await profilesGet(call("profiles", cookie));
    assert.equal(late.status, 200);
    assert.equal(provider.tokenRequests.length, 1);
    assert.equal(seen[2], "Bearer renewed-access-1");
  } finally {
    await provider.close();
  }
});

test("renewal: the session endpoint counts an expired but renewable session as signed in, and an unrenewable one as not", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    const renewable = await (await sessionGet(call("auth/session", cookieFor()))).json();
    assert.equal(renewable.signedIn, true);
    const dead = await (
      await sessionGet(call("auth/session", cookieFor({ refreshToken: undefined })))
    ).json();
    assert.equal(dead.signedIn, false);
    assert.equal(provider.tokenRequests.length, 0);
  } finally {
    await provider.close();
  }
});

test("previous secret: a session made with it is read, and written again with the current secret", async () => {
  const provider = await startFakeProvider();
  try {
    const seen = stubApi();
    switchOn(provider);
    const cookie = cookieFor({ expiresAt: now() + 3000 }, OLD_SECRET);
    const without = await profilesGet(call("profiles", cookie));
    assert.equal(without.status, 401);

    switchOn(provider, { EUNOMIA_WEB_SESSION_SECRET_PREVIOUS: OLD_SECRET });
    const response = await profilesGet(call("profiles", cookie));
    assert.equal(response.status, 200);
    assert.deepEqual(seen, ["Bearer old-access-token"]);
    const rewritten = cookieHeaderFrom(setCookies(response));
    assert.ok(readSession(call("profiles", rewritten), SECRET));
    assert.equal(readSession(call("profiles", rewritten), OLD_SECRET), null);
  } finally {
    await provider.close();
  }
});
