/**
 * The reviewer queue's two decision pass-throughs (E09, doc 23, section 3,
 * item 5): POST /api/approvals/:approvalId/decision and
 * PATCH /api/challenges/:challengeId/status each reach their one existing API
 * route with the caller's token and body; the API checks the reviewer role.
 * An id that is not a plain id never reaches the API.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { POST as decide } from "./[approvalId]/decision/route";
import { PATCH as setStatus } from "../challenges/[challengeId]/status/route";
import { sessionCookieHeaders, type Session } from "../_lib/session";
import { cookieHeaderFrom } from "../_lib/test-provider";
import { OPENED_BY_CHANGED_ERROR, OPENED_BY_HEADER } from "../_lib/upstream-auth";

const ORIGINAL_FETCH = globalThis.fetch;
type Seen = { url: string; method: string; authorization?: string; body?: string };

function stubFetch(status = 200): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      authorization: headers.authorization,
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    return new Response(JSON.stringify({ error: "reviewer role required" }), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return seen;
}

const SECRET = "0123456789abcdef0123456789abcdef-secret";
const WEB = "https://web.example";
const SIGN_IN_ON = {
  EUNOMIA_WEB_OIDC_ISSUER: "https://idp.example",
  EUNOMIA_WEB_OIDC_CLIENT_ID: "eunomia-web",
  EUNOMIA_WEB_OIDC_REDIRECT_URI: `${WEB}/api/auth/callback`,
  EUNOMIA_WEB_SESSION_SECRET: SECRET,
};

test.afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  for (const name of Object.keys(SIGN_IN_ON)) delete process.env[name];
});

/** With sign-in off, the page's viewer is the typed token: `token:<token>`. */
const request = (
  method: string,
  body: string,
  openedBy: string | null = "token:demo-reviewer-001",
) =>
  new Request("http://localhost:3000/api/x", {
    method,
    headers: {
      authorization: "Bearer demo-reviewer-001",
      "content-type": "application/json",
      ...(openedBy === null ? {} : { [OPENED_BY_HEADER]: encodeURIComponent(openedBy) }),
    },
    body,
  });

/** A signed-in session for `subject`, as the session cookie the browser sends. */
function sessionCookie(subject: string): string {
  const now = Math.floor(Date.now() / 1000);
  const session: Session = {
    accessToken: `access-${subject}`,
    expiresAt: now + 3600,
    subject,
    signedInAt: now - 60,
  };
  return cookieHeaderFrom(sessionCookieHeaders(new Request(`${WEB}/`), session, SECRET));
}

/** A same-site request with sign-in on: the session cookie (if any) and who opened the decision. */
const signedInRequest = (method: string, body: string, cookie: string | null, openedBy: string) =>
  new Request(`${WEB}/api/x`, {
    method,
    headers: {
      origin: WEB,
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
      [OPENED_BY_HEADER]: encodeURIComponent(openedBy),
    },
    body,
  });
const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });

const ID = "11111111-1111-4111-8111-111111111111";

test("a decision and a status change reach their one API route with the token and body", async () => {
  let seen = stubFetch();
  const decided = await decide(
    request("POST", '{"decision":"approved"}'),
    params({ approvalId: ID }),
  );
  assert.equal(decided.status, 200);
  assert.equal(seen[0]!.method, "POST");
  assert.equal(new URL(seen[0]!.url).pathname, `/v1/approvals/${ID}/decision`);
  assert.equal(seen[0]!.authorization, "Bearer demo-reviewer-001");
  assert.equal(seen[0]!.body, '{"decision":"approved"}');

  seen = stubFetch();
  const moved = await setStatus(
    request("PATCH", '{"status":"closed"}'),
    params({ challengeId: ID }),
  );
  assert.equal(moved.status, 200);
  assert.equal(seen[0]!.method, "PATCH");
  assert.equal(new URL(seen[0]!.url).pathname, `/v1/challenges/${ID}/status`);
  assert.equal(seen[0]!.body, '{"status":"closed"}');
});

test("the API's refusal of a customer (403) reaches the browser as it is", async () => {
  stubFetch(403);
  const refused = await decide(
    request("POST", '{"decision":"approved"}'),
    params({ approvalId: ID }),
  );
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { error: "reviewer role required" });
});

test("an id that is not a plain id is refused with 400 and never sent on", async () => {
  const seen = stubFetch();
  for (const bad of ["../goal", "a/b", "x?y=1", "", "a".repeat(200)]) {
    assert.equal((await decide(request("POST", "{}"), params({ approvalId: bad }))).status, 400);
    assert.equal(
      (await setStatus(request("PATCH", "{}"), params({ challengeId: bad }))).status,
      400,
    );
  }
  assert.equal(seen.length, 0);
});

// Issue #231, item 1: the web server sends a decision on only for the reviewer who opened it.

test("sign-in on: the same person who opened the decision is sent on, without the opened-by header", async () => {
  Object.assign(process.env, SIGN_IN_ON);
  let seen = stubFetch();
  const cookie = sessionCookie("person-1");
  const decided = await decide(
    signedInRequest("POST", '{"decision":"approved"}', cookie, "signed-in:person-1"),
    params({ approvalId: ID }),
  );
  assert.equal(decided.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.authorization, "Bearer access-person-1");
  seen = stubFetch();
  const moved = await setStatus(
    signedInRequest("PATCH", '{"status":"closed"}', cookie, "signed-in:person-1"),
    params({ challengeId: ID }),
  );
  assert.equal(moved.status, 200);
  assert.equal(seen.length, 1);
});

test("the opened-by value never reaches the API", async () => {
  const headersSeen: Record<string, string>[] = [];
  globalThis.fetch = (async (_input: URL | RequestInfo, init?: RequestInit) => {
    headersSeen.push({ ...(init?.headers as Record<string, string>) });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  await decide(request("POST", '{"decision":"approved"}'), params({ approvalId: ID }));
  assert.equal(headersSeen.length, 1);
  assert.equal(OPENED_BY_HEADER in headersSeen[0]!, false);
  assert.equal(JSON.stringify(headersSeen[0]).includes("token:demo-reviewer-001"), false);
});

test("sign-in on: another person signed in, so 409 in plain words and nothing is sent", async () => {
  Object.assign(process.env, SIGN_IN_ON);
  const seen = stubFetch();
  const cookie = sessionCookie("person-2");
  for (const answer of [
    await decide(
      signedInRequest("POST", '{"decision":"approved"}', cookie, "signed-in:person-1"),
      params({ approvalId: ID }),
    ),
    await setStatus(
      signedInRequest("PATCH", '{"status":"closed"}', cookie, "signed-in:person-1"),
      params({ challengeId: ID }),
    ),
  ]) {
    assert.equal(answer.status, 409);
    assert.deepEqual(await answer.json(), { error: OPENED_BY_CHANGED_ERROR, viewerChanged: true });
  }
  assert.equal(seen.length, 0);
});

test("sign-in on: signed out, so 401 and nothing is sent", async () => {
  Object.assign(process.env, SIGN_IN_ON);
  const seen = stubFetch();
  const answer = await decide(
    signedInRequest("POST", '{"decision":"approved"}', null, "signed-in:person-1"),
    params({ approvalId: ID }),
  );
  assert.equal(answer.status, 401);
  assert.equal(seen.length, 0);
});

test("sign-in off: a different token than the one that opened the decision is refused with 409", async () => {
  const seen = stubFetch();
  const answer = await decide(
    request("POST", '{"decision":"approved"}', "token:demo-reviewer-002"),
    params({ approvalId: ID }),
  );
  assert.equal(answer.status, 409);
  assert.equal(seen.length, 0);
});

test("sign-in off: no token at all is not signed in (401), and nothing is sent", async () => {
  const seen = stubFetch();
  const answer = await decide(
    new Request("http://localhost:3000/api/x", {
      method: "POST",
      headers: { [OPENED_BY_HEADER]: "token%3Ax" },
      body: "{}",
    }),
    params({ approvalId: ID }),
  );
  assert.equal(answer.status, 401);
  assert.equal(seen.length, 0);
});

test("a decision that does not say who opened it is refused with 400 and never sent", async () => {
  const seen = stubFetch();
  for (const openedBy of [null, ""]) {
    const answer = await decide(
      request("POST", '{"decision":"approved"}', openedBy),
      params({ approvalId: ID }),
    );
    assert.equal(answer.status, 400);
  }
  const malformed = new Request("http://localhost:3000/api/x", {
    method: "PATCH",
    headers: { authorization: "Bearer demo-reviewer-001", [OPENED_BY_HEADER]: "%E0%A4%A" },
    body: "{}",
  });
  assert.equal((await setStatus(malformed, params({ challengeId: ID }))).status, 400);
  assert.equal(seen.length, 0);
});
