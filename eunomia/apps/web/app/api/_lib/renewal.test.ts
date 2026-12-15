import assert from "node:assert/strict";
import test from "node:test";
import { GET as sessionGet } from "../auth/session/route";
import { GET as profilesGet } from "../profiles/route";
import { GET as streamGet } from "../realtime/stream/route";
import { resetProviderConfigurationCache } from "./oidc";
import { POST as signOutPost } from "../auth/sign-out/route";
import { renewalTuning, resetRenewals } from "./renewal";
import { withUpstreamAuth } from "./upstream-auth";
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
  "EUNOMIA_WEB_SESSION_MAX_HOURS",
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
    signedInAt: now() - 600,
    ...overrides,
  };
  return cookieHeaderFrom(sessionCookieHeaders(new Request(`${WEB}/`), session, secret));
}

const call = (path: string, cookie: string) =>
  new Request(`${WEB}/api/${path}`, { headers: { cookie } });

const setCookies = (response: Response) => response.headers.getSetCookie();

/** True only when there are Set-Cookie lines and every one of them removes a cookie. */
function expired(response: Response) {
  const lines = setCookies(response);
  return lines.length > 0 && lines.every((line) => line.includes("Max-Age=0"));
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
    assert.ok(expired(response));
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
    assert.ok(expired(response));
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

test("renewal keeps the original sign-in time and name", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    stubApi();
    const signedInAt = now() - 3000;
    const response = await profilesGet(
      call("profiles", cookieFor({ signedInAt, name: "Alex Morgan" })),
    );
    const next = readSession(call("profiles", cookieHeaderFrom(setCookies(response))), SECRET);
    assert.equal(next?.signedInAt, signedInAt);
    assert.equal(next?.name, "Alex Morgan");
  } finally {
    await provider.close();
  }
});

test("lifetime: a session older than the longest sign-in is signed out and never renewed, even with a valid token", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider, { EUNOMIA_WEB_SESSION_MAX_HOURS: "1" });
    const seen = stubApi();
    const tooOld = { signedInAt: now() - 7200 };
    const valid = await profilesGet(
      call("profiles", cookieFor({ ...tooOld, expiresAt: now() + 3000 })),
    );
    assert.equal(valid.status, 401);
    assert.ok(expired(valid));
    const renewable = await profilesGet(call("profiles", cookieFor(tooOld)));
    assert.equal(renewable.status, 401);
    assert.ok(expired(renewable));
    assert.equal(seen.length, 0);
    assert.equal(provider.tokenRequests.length, 0);
    const info = await (await sessionGet(call("auth/session", cookieFor(tooOld)))).json();
    assert.equal(info.signedIn, false);
    // Inside the limit it still works.
    const fine = await profilesGet(
      call("profiles", cookieFor({ signedInAt: now() - 600, expiresAt: now() + 3000 })),
    );
    assert.equal(fine.status, 200);
  } finally {
    await provider.close();
  }
});

test("two sessions of the same person do not share a renewal", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    const seen = stubApi();
    const first = cookieFor({ refreshToken: "refresh-token-xyz" });
    const second = cookieFor({ refreshToken: "some-other-refresh-token" });
    const [a, b] = await Promise.all([
      profilesGet(call("profiles", first)),
      profilesGet(call("profiles", second)),
    ]);
    assert.equal(provider.tokenRequests.length, 2);
    assert.equal(a.status, 200);
    // The provider knows only one refresh token, so the other session is refused, not given the first one's result.
    assert.equal(b.status, 401);
    assert.deepEqual(seen, ["Bearer renewed-access-1"]);
  } finally {
    await provider.close();
  }
});

test("a finished renewal is reused for 30 seconds and not after", async () => {
  const provider = await startFakeProvider();
  try {
    switchOn(provider);
    const seen = stubApi();
    let clock = 1_000_000;
    renewalTuning.now = () => clock;
    const cookie = cookieFor();
    assert.equal((await profilesGet(call("profiles", cookie))).status, 200);
    clock += 29_000;
    assert.equal((await profilesGet(call("profiles", cookie))).status, 200);
    assert.equal(provider.tokenRequests.length, 1);
    clock += 2_000;
    // Now the old refresh token goes to the provider again, which has already rotated it.
    const late = await profilesGet(call("profiles", cookie));
    assert.equal(provider.tokenRequests.length, 2);
    assert.equal(late.status, 401);
    assert.equal(seen.length, 2);
  } finally {
    await provider.close();
  }
});

test("a provider that does not answer in time gives 401 and clears the session", async () => {
  const provider = await startFakeProvider();
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    switchOn(provider);
    const seen = stubApi();
    provider.refreshDelayMs = 500;
    renewalTuning.timeoutMs = 50;
    const response = await profilesGet(call("profiles", cookieFor()));
    assert.equal(response.status, 401);
    assert.ok(expired(response));
    assert.equal(seen.length, 0);
  } finally {
    console.warn = warn;
    await provider.close();
  }
});

test("a provider that is down does not sign out a person whose token still works", async () => {
  const provider = await startFakeProvider();
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    switchOn(provider);
    const seen = stubApi();
    provider.refreshMode = "down";
    const response = await profilesGet(call("profiles", cookieFor({ expiresAt: now() + 30 })));
    assert.equal(response.status, 200);
    assert.deepEqual(seen, ["Bearer old-access-token"]);
    assert.deepEqual(setCookies(response), []);
    // A refusal is different: the provider said no, so the session ends.
    provider.refreshMode = "refuse";
    resetRenewals();
    const refused = await profilesGet(call("profiles", cookieFor({ expiresAt: now() + 30 })));
    assert.equal(refused.status, 401);
  } finally {
    console.warn = warn;
    await provider.close();
  }
});

test("if the route fails after a renewal, the answer is 500 and still carries the new cookies", async () => {
  const provider = await startFakeProvider();
  const error = console.error;
  console.error = () => undefined;
  try {
    switchOn(provider);
    const response = await withUpstreamAuth(call("x", cookieFor()), {}, async () => {
      throw new Error("boom");
    });
    assert.equal(response.status, 500);
    assert.ok(setCookies(response).some((line) => line.startsWith("eunomia_session=")));
    assert.equal(provider.tokenRequests.length, 1);
  } finally {
    console.error = error;
    await provider.close();
  }
});

const signOut = (cookie: string) =>
  signOutPost(
    new Request(`${WEB}/api/auth/sign-out`, { method: "POST", headers: { cookie, origin: WEB } }),
  );

test("sign-out asks the provider to revoke the refresh token and clears the cookies", async () => {
  const provider = await startFakeProvider({ revocation: true });
  try {
    switchOn(provider);
    const response = await signOut(cookieFor());
    assert.equal(response.status, 303);
    assert.deepEqual(provider.revoked, ["refresh-token-xyz"]);
    assert.ok(expired(response));
  } finally {
    await provider.close();
  }
});

test("sign-out still works when revocation fails or the provider offers none", async () => {
  const provider = await startFakeProvider({ revocation: true });
  const warn = console.warn;
  const logged: string[] = [];
  console.warn = (message: string) => logged.push(message);
  try {
    switchOn(provider);
    provider.revokeFails = true;
    const failed = await signOut(cookieFor());
    assert.equal(failed.status, 303);
    assert.ok(expired(failed));
    assert.equal(logged.length, 1);
    assert.doesNotMatch(logged[0], /refresh-token-xyz/);
  } finally {
    console.warn = warn;
    await provider.close();
  }
  const plain = await startFakeProvider();
  try {
    resetProviderConfigurationCache();
    switchOn(plain);
    const response = await signOut(cookieFor());
    assert.equal(response.status, 303);
    assert.deepEqual(plain.revoked, []);
  } finally {
    await plain.close();
  }
});

test("sign-out drops the remembered renewal, so the old cookie cannot be answered from memory", async () => {
  const provider = await startFakeProvider({ revocation: true });
  try {
    switchOn(provider);
    stubApi();
    const cookie = cookieFor();
    assert.equal((await profilesGet(call("profiles", cookie))).status, 200);
    await signOut(cookie);
    const again = await profilesGet(call("profiles", cookie));
    assert.equal(again.status, 401);
    assert.equal(provider.tokenRequests.length, 2);
  } finally {
    await provider.close();
  }
});
