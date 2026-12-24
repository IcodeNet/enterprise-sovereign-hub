import assert from "node:assert/strict";
import test from "node:test";
import { GET as challengesGet, POST as challengesPost } from "../challenges/route";
import { POST as chatPost } from "../chat/route";
import { GET as installationGet } from "../installation/route";
import { GET as profilesGet } from "../profiles/route";
import { PUT as goalPut } from "../goal/route";
import { GET as streamGet } from "../realtime/stream/route";
import { GET as traceGet } from "../traces/[traceId]/route";
import { GET as approvalGet } from "../approvals/[approvalId]/route";
import { GET as policyGet } from "../dev/policy/route";
import { CHECKED_AS_HEADER } from "./forward";
import { refuseCrossSiteChange } from "./origin";
import { sessionCookieHeaders, type Session } from "./session";
import { cookieHeaderFrom } from "./test-provider";

const ORIGINAL_FETCH = globalThis.fetch;
const SECRET = "0123456789abcdef0123456789abcdef-secret";
const WEB = "https://web.example";
const ON = {
  EUNOMIA_WEB_OIDC_ISSUER: "https://idp.example",
  EUNOMIA_WEB_OIDC_CLIENT_ID: "eunomia-web",
  EUNOMIA_WEB_OIDC_REDIRECT_URI: `${WEB}/api/auth/callback`,
  EUNOMIA_WEB_SESSION_SECRET: SECRET,
};

type Seen = { url: string; headers: Record<string, string> };

function stubFetch(): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    seen.push({ url: String(input), headers: { ...(init?.headers as Record<string, string>) } });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return seen;
}

test.afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  for (const name of Object.keys(ON)) delete process.env[name];
});

const switchOn = () => Object.assign(process.env, ON);

function signedInCookie(overrides: Partial<Session> = {}): string {
  const session: Session = {
    accessToken: "session-access-token",
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    subject: "person-123",
    signedInAt: Math.floor(Date.now() / 1000) - 60,
    ...overrides,
  };
  return cookieHeaderFrom(sessionCookieHeaders(new Request(`${WEB}/`), session, SECRET));
}

const ctx = (id: string) => ({ params: Promise.resolve({ traceId: id, approvalId: id }) });
const originRequest = (method: string, origin?: string) =>
  new Request(`${WEB}/api/x`, { method, headers: origin ? { origin } : {} });
const BROWSER_TOKEN = "Bearer demo-customer-001";
const call = (path: string, init: RequestInit & { cookie?: string; origin?: string } = {}) => {
  const { cookie, origin, headers, ...rest } = init;
  return new Request(`${WEB}/api/${path}`, {
    ...rest,
    headers: {
      authorization: BROWSER_TOKEN,
      ...(cookie ? { cookie } : {}),
      ...(origin ? { origin } : {}),
      ...(headers as Record<string, string>),
    },
  });
};

test("sign-in on: a forwarded call sends the session token and ignores the browser's header", async () => {
  switchOn();
  const seen = stubFetch();
  const response = await profilesGet(call("profiles", { cookie: signedInCookie() }));
  assert.equal(response.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].headers.authorization, "Bearer session-access-token");
});

test("sign-in on: with no session every route answers 401 and never calls the API", async () => {
  switchOn();
  const seen = stubFetch();
  const answers = [
    await profilesGet(call("profiles")),
    await goalPut(call("goal", { method: "PUT", origin: WEB, body: "{}" })),
    await streamGet(call("realtime/stream")),
    await chatPost(call("chat", { method: "POST", origin: WEB, body: "{}" })),
    await challengesGet(call("challenges")),
    await challengesPost(call("challenges", { method: "POST", origin: WEB, body: "{}" })),
    await traceGet(call("traces/t1"), ctx("t1")),
    await approvalGet(call("approvals/a1"), ctx("a1")),
    // An expired session with no refresh token counts as no session.
    await profilesGet(call("profiles", { cookie: signedInCookie({ expiresAt: 1 }) })),
  ];
  for (const response of answers) {
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "not signed in" });
  }
  assert.equal(seen.length, 0);
});

test("sign-in on: the realtime stream and the four older routes send the session token too", async () => {
  switchOn();
  const cookie = signedInCookie();
  const seen = stubFetch();
  await streamGet(call("realtime/stream", { cookie }));
  await chatPost(call("chat", { method: "POST", origin: WEB, cookie, body: "{}" }));
  await challengesGet(call("challenges", { cookie }));
  await challengesPost(call("challenges", { method: "POST", origin: WEB, cookie, body: "{}" }));
  await traceGet(call("traces/t1", { cookie }), ctx("t1"));
  await approvalGet(call("approvals/a1", { cookie }), ctx("a1"));
  assert.equal(seen.length, 6);
  for (const one of seen)
    assert.equal(one.headers.authorization, "Bearer session-access-token", one.url);
});

test("sign-in on: installation (open by design) still works with no session, and sends no token", async () => {
  switchOn();
  const seen = stubFetch();
  const response = await installationGet(call("installation"));
  assert.equal(response.status, 200);
  assert.equal(seen[0].headers.authorization, undefined);
});

test("sign-in on: a cross-site change gets 403, a same-origin one passes, a read is unaffected", async () => {
  switchOn();
  const cookie = signedInCookie();
  const seen = stubFetch();
  const body = JSON.stringify({ title: "x" });
  const cross = await goalPut(
    call("goal", { method: "PUT", cookie, body, origin: "https://evil.example" }),
  );
  assert.equal(cross.status, 403);
  const noOrigin = await goalPut(call("goal", { method: "PUT", cookie, body }));
  assert.equal(noOrigin.status, 403);
  assert.equal(seen.length, 0);

  const same = await goalPut(call("goal", { method: "PUT", cookie, body, origin: WEB }));
  assert.equal(same.status, 200);
  assert.equal(seen.length, 1);

  const read = await profilesGet(call("profiles", { cookie, origin: "https://evil.example" }));
  assert.equal(read.status, 200);

  const cross2 = await chatPost(
    call("chat", { method: "POST", cookie, body: "{}", origin: "https://evil.example" }),
  );
  assert.equal(cross2.status, 403);
});

test("the origin check covers POST, PUT, PATCH and DELETE, and is off when sign-in is off", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal(
      refuseCrossSiteChange(
        originRequest(method, "https://evil.example"),
        ON.EUNOMIA_WEB_OIDC_REDIRECT_URI,
      )?.status,
      403,
      method,
    );
    assert.equal(
      refuseCrossSiteChange(originRequest(method, WEB), ON.EUNOMIA_WEB_OIDC_REDIRECT_URI),
      null,
      method,
    );
    assert.equal(
      refuseCrossSiteChange(originRequest(method, "https://evil.example"), null),
      null,
      method,
    );
  }
  assert.equal(
    refuseCrossSiteChange(
      originRequest("GET", "https://evil.example"),
      ON.EUNOMIA_WEB_OIDC_REDIRECT_URI,
    ),
    null,
  );
});

test("sign-in off: the browser's Authorization header goes through as before, whatever cookies or origin", async () => {
  const seen = stubFetch();
  const response = await goalPut(
    call("goal", { method: "PUT", body: "{}", origin: "https://evil.example" }),
  );
  assert.equal(response.status, 200);
  assert.equal(seen[0].headers.authorization, BROWSER_TOKEN);
  await streamGet(call("realtime/stream"));
  assert.equal(seen[1].headers.authorization, BROWSER_TOKEN);
});

test("half-configured sign-in makes the forwarding routes answer a clear 500, without calling the API", async () => {
  process.env.EUNOMIA_WEB_OIDC_ISSUER = "https://idp.example";
  const seen = stubFetch();
  const response = await profilesGet(call("profiles"));
  assert.equal(response.status, 500);
  assert.match((await response.json()).error, /half configured/);
  assert.equal(seen.length, 0);
});

test("sign-in on: the staff check's answer names who it checked; other routes and sign-in off do not (issue #240)", async () => {
  switchOn();
  stubFetch();
  const checked = await policyGet(call("dev/policy", { cookie: signedInCookie() }));
  assert.equal(checked.status, 200);
  assert.equal(
    decodeURIComponent(checked.headers.get(CHECKED_AS_HEADER) ?? ""),
    "signed-in:person-123",
  );
  const other = await profilesGet(call("profiles", { cookie: signedInCookie() }));
  assert.equal(other.headers.get(CHECKED_AS_HEADER), null);
  // No session: 401 from the web server itself, naming nobody.
  const none = await policyGet(call("dev/policy"));
  assert.equal(none.status, 401);
  assert.equal(none.headers.get(CHECKED_AS_HEADER), null);

  for (const name of Object.keys(ON)) delete process.env[name];
  const off = await policyGet(call("dev/policy"));
  assert.equal(off.status, 200);
  assert.equal(off.headers.get(CHECKED_AS_HEADER), null);
});
