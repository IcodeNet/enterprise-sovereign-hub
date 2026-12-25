import assert from "node:assert/strict";
import test from "node:test";
import { GET, POST } from "./route";

const ORIGINAL_FETCH = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  delete process.env.EUNOMIA_WEB_CHALLENGES_UPSTREAM_TIMEOUT_MS;
});

test("challenges adapter GET forwards auth and preserves upstream payload", async () => {
  let seenAuthorization: string | null = null;
  let seenUrl = "";

  globalThis.fetch = (async (requestInput: URL | RequestInfo, init?: RequestInit) => {
    seenUrl = String(requestInput);
    seenAuthorization =
      init?.headers && typeof init.headers === "object" && "authorization" in init.headers
        ? (init.headers as Record<string, string>).authorization
        : null;
    return new Response(JSON.stringify({ items: [{ status: "open" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const request = new Request("http://localhost:3000/api/challenges", {
    method: "GET",
    headers: { authorization: "Bearer demo-customer-001", accept: "application/json" },
  });

  const response = await GET(request);
  assert.equal(response.status, 200);
  assert.ok(seenUrl.endsWith("/v1/challenges"));
  assert.equal(seenAuthorization, "Bearer demo-customer-001");
  assert.deepEqual((await response.json()) as { items: Array<{ status: string }> }, {
    items: [{ status: "open" }],
  });
});

test("challenges adapter POST forwards challenge body", async () => {
  let seenBody = "";

  globalThis.fetch = (async (_requestInput: URL | RequestInfo, init?: RequestInit) => {
    seenBody = typeof init?.body === "string" ? init.body : "";
    return new Response(JSON.stringify({ challengeId: "c-123" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const payload = {
    traceId: "t-1",
    reason: "needs-human-review",
    requestedAction: "human-review",
    details: "Requested from chat UI challenge button.",
  };
  const request = new Request("http://localhost:3000/api/challenges", {
    method: "POST",
    headers: {
      authorization: "Bearer demo-customer-001",
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const response = await POST(request);
  assert.equal(response.status, 201);
  assert.deepEqual(JSON.parse(seenBody) as typeof payload, payload);
});

test("challenges adapter rejects oversized request bodies", async () => {
  const largeBody = JSON.stringify({ details: "x".repeat(12_000) });
  const request = new Request("http://localhost:3000/api/challenges", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: largeBody,
  });

  const response = await POST(request);
  assert.equal(response.status, 413);
  const payload = (await response.json()) as { error: string };
  assert.match(payload.error, /exceeds 8192 bytes/i);
});

test("challenges adapter returns upstream unavailable when upstream times out", async () => {
  process.env.EUNOMIA_WEB_CHALLENGES_UPSTREAM_TIMEOUT_MS = "100";

  globalThis.fetch = ((_requestInput: URL | RequestInfo, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) {
        reject(new Error("Missing abort signal"));
        return;
      }

      signal.addEventListener(
        "abort",
        () => reject(new DOMException("The operation was aborted", "AbortError")),
        { once: true },
      );
    })) as typeof fetch;

  const request = new Request("http://localhost:3000/api/challenges", {
    method: "GET",
    headers: { authorization: "Bearer demo-customer-001" },
  });

  const response = await GET(request);
  assert.equal(response.status, 502);
  const payload = (await response.json()) as { error: string; upstreamUnavailable?: boolean };
  assert.equal(payload.error, "Challenges upstream unavailable.");
  assert.equal(payload.upstreamUnavailable, true);
});

test("challenges adapter answers are marked private, no-store, whatever the API says (issue #246)", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ items: [] }), {
      status: 200,
      headers: { "content-type": "application/json", "cache-control": "public, max-age=60" },
    })) as typeof fetch;

  const getResponse = await GET(
    new Request("http://localhost:3000/api/challenges", {
      method: "GET",
      headers: { authorization: "Bearer demo-customer-001" },
    }),
  );
  assert.equal(getResponse.status, 200);
  assert.equal(getResponse.headers.get("cache-control"), "private, no-store");

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: "Not allowed." }), {
      status: 403,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;

  const postResponse = await POST(
    new Request("http://localhost:3000/api/challenges", {
      method: "POST",
      headers: { authorization: "Bearer demo-customer-001", "content-type": "application/json" },
      body: JSON.stringify({ traceId: "t-1" }),
    }),
  );
  assert.equal(postResponse.status, 403);
  assert.equal(postResponse.headers.get("cache-control"), "private, no-store");
});
