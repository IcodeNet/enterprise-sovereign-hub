import assert from "node:assert/strict";
import test from "node:test";
import { DELETE as goalDelete, GET as goalGet, PUT as goalPut } from "../goal/route";
import { GET as modelsGet } from "../models/route";
import { GET as profilesGet } from "../profiles/route";
import { GET as installationGet } from "../installation/route";
import { POST as feedbackPost } from "../feedback/route";
import { POST as confirmPost } from "../writes/[writeId]/confirm/route";
import { GET as policyGet } from "../dev/policy/route";
import {
  FORWARDED_CACHE_CONTROL,
  forwardToApi,
  resolveUpstreamTimeoutMs,
  safePathId,
} from "./forward";

const ORIGINAL_FETCH = globalThis.fetch;
const WRITE_ID = "6f1d3c1e-8a7b-4c55-9a39-2f9d2c1b7e01";

type Seen = { url: string; method: string; headers: Record<string, string>; body?: unknown };

function stubFetch(status = 200, payload: unknown = { ok: true }): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      body: init?.body,
    });
    return new Response(status === 204 ? null : JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return seen;
}

test.afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  delete process.env.EUNOMIA_WEB_UPSTREAM_TIMEOUT_MS;
});

const ctx = (writeId: string) => ({ params: Promise.resolve({ writeId }) });
const call = (path: string, init: RequestInit = {}) =>
  new Request(`http://localhost:3000/api/${path}`, init);

test("each simple route goes to its one fixed upstream path", async () => {
  const cases: Array<[string, () => Promise<Response>, string, string]> = [
    ["goal GET", () => goalGet(call("goal")), "GET", "/v1/goal"],
    ["goal DELETE", () => goalDelete(call("goal", { method: "DELETE" })), "DELETE", "/v1/goal"],
    ["models", () => modelsGet(call("models")), "GET", "/v1/models"],
    ["profiles", () => profilesGet(call("profiles")), "GET", "/v1/profiles"],
    ["installation", () => installationGet(call("installation")), "GET", "/v1/installation"],
  ];
  for (const [name, run, method, path] of cases) {
    const seen = stubFetch();
    const response = await run();
    assert.equal(response.status, 200, name);
    assert.equal(seen[0].method, method, name);
    assert.equal(new URL(seen[0].url).pathname, path, name);
  }
});

test("goal PUT and feedback POST pass the body and the content type on", async () => {
  const seen = stubFetch(200, { goal: { title: "Save" } });
  const body = JSON.stringify({ title: "Save" });
  await goalPut(
    call("goal", { method: "PUT", body, headers: { "content-type": "application/json" } }),
  );
  await feedbackPost(
    call("feedback", {
      method: "POST",
      body: '{"rating":"up"}',
      headers: { "content-type": "application/json" },
    }),
  );
  assert.equal(seen[0].body, body);
  assert.equal(seen[0].headers["content-type"], "application/json");
  assert.equal(new URL(seen[1].url).pathname, "/v1/feedback");
  assert.equal(seen[1].body, '{"rating":"up"}');
});

test("authorization, content-type and idempotency-key are forwarded; other headers are not", async () => {
  const seen = stubFetch();
  await forwardToApi(
    call("goal", {
      method: "POST",
      body: "{}",
      headers: {
        authorization: "Bearer demo-customer-001",
        "content-type": "application/json",
        "idempotency-key": "key-1",
        cookie: "secret=1",
        "x-other": "no",
      },
    }),
    { upstreamPath: "/v1/goal", label: "Goal" },
  );
  assert.equal(seen[0].headers.authorization, "Bearer demo-customer-001");
  assert.equal(seen[0].headers["idempotency-key"], "key-1");
  assert.equal(seen[0].headers.cookie, undefined);
  assert.equal(seen[0].headers["x-other"], undefined);
});

test("installation works without an authorization header", async () => {
  const seen = stubFetch();
  await installationGet(call("installation"));
  assert.equal(seen[0].headers.authorization, undefined);
});

test("status and JSON body of the API come back unchanged, errors included", async () => {
  stubFetch(403, { error: "Forbidden" });
  const response = await modelsGet(call("models"));
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "Forbidden" });
});

test("every forwarded answer, the staff check included, is marked private, no-store (issue #243)", async () => {
  assert.equal(FORWARDED_CACHE_CONTROL, "private, no-store");
  const cases: Array<[string, () => Promise<Response>]> = [
    ["staff check", () => policyGet(call("dev/policy"))],
    ["profiles", () => profilesGet(call("profiles"))],
    ["goal DELETE", () => goalDelete(call("goal", { method: "DELETE" }))],
  ];
  for (const [name, run] of cases) {
    stubFetch();
    const response = await run();
    assert.equal(response.status, 200, name);
    assert.equal(response.headers.get("cache-control"), "private, no-store", name);
  }
  stubFetch(403, { error: "forbidden" });
  const refused = await policyGet(call("dev/policy"));
  assert.equal(refused.status, 403);
  assert.equal(refused.headers.get("cache-control"), "private, no-store");
});

test("an empty 204 answer stays empty", async () => {
  stubFetch(204);
  const response = await goalDelete(call("goal", { method: "DELETE" }));
  assert.equal(response.status, 204);
  assert.equal(await response.text(), "");
});

test("confirming a write encodes the id into the one upstream path", async () => {
  const seen = stubFetch(200, { status: "done" });
  const response = await confirmPost(
    call(`writes/${WRITE_ID}/confirm`, {
      method: "POST",
      body: JSON.stringify({ accountId: "a-1" }),
      headers: { authorization: "Bearer t", "content-type": "application/json" },
    }),
    ctx(WRITE_ID),
  );
  assert.equal(response.status, 200);
  assert.equal(new URL(seen[0].url).pathname, `/v1/writes/${WRITE_ID}/confirm`);
  assert.equal(seen[0].headers.authorization, "Bearer t");
});

test("a write id that is not a plain id is refused and never sent on", async () => {
  const seen = stubFetch();
  for (const bad of ["../goal", "a/b", "a%2Fb", "x?y=1", "", "a".repeat(200)]) {
    const response = await confirmPost(call("writes/x/confirm", { method: "POST" }), ctx(bad));
    assert.equal(response.status, 400, bad);
  }
  assert.equal(seen.length, 0);
  assert.equal(safePathId("ok-id_1"), "ok-id_1");
  assert.equal(safePathId(undefined), null);
});

test("an oversized request body is refused with 413 and not sent on", async () => {
  const seen = stubFetch();
  const response = await feedbackPost(
    call("feedback", { method: "POST", body: "x".repeat(12_000) }),
  );
  assert.equal(response.status, 413);
  assert.equal(seen.length, 0);
});

test("an unreachable API gives 502", async () => {
  globalThis.fetch = (async () => {
    throw new Error("connection refused");
  }) as typeof fetch;
  const response = await profilesGet(call("profiles"));
  assert.equal(response.status, 502);
  assert.equal(
    ((await response.json()) as { upstreamUnavailable: boolean }).upstreamUnavailable,
    true,
  );
});

test("an API that does not answer in time gives 502", async () => {
  process.env.EUNOMIA_WEB_UPSTREAM_TIMEOUT_MS = "100";
  globalThis.fetch = ((_input: URL | RequestInfo, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    })) as typeof fetch;
  const response = await goalGet(call("goal"));
  assert.equal(response.status, 502);
});

test("the timeout setting is honoured only between 0.1 s and 30 s", () => {
  assert.equal(resolveUpstreamTimeoutMs({}), 10_000);
  assert.equal(resolveUpstreamTimeoutMs({ EUNOMIA_WEB_UPSTREAM_TIMEOUT_MS: "5000" }), 5_000);
  assert.equal(resolveUpstreamTimeoutMs({ EUNOMIA_WEB_UPSTREAM_TIMEOUT_MS: "5" }), 10_000);
  assert.equal(resolveUpstreamTimeoutMs({ EUNOMIA_WEB_UPSTREAM_TIMEOUT_MS: "abc" }), 10_000);
});

test("the browser cancelling stops the API call at once, not when the timer runs out", async () => {
  let upstreamStopped = false;
  globalThis.fetch = ((_input: URL | RequestInfo, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        upstreamStopped = true;
        reject(new Error("aborted"));
      });
    })) as typeof fetch;
  const browser = new AbortController();
  const pending = goalGet(call("goal", { signal: browser.signal }));
  browser.abort();
  const response = await pending;
  assert.equal(upstreamStopped, true);
  assert.equal(response.status, 502);
});
