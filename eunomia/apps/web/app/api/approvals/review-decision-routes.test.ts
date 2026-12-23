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

test.afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
});

const request = (method: string, body: string) =>
  new Request("http://localhost:3000/api/x", {
    method,
    headers: { authorization: "Bearer demo-reviewer-001", "content-type": "application/json" },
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
