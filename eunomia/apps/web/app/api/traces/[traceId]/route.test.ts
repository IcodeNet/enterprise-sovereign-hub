import assert from "node:assert/strict";
import test from "node:test";
import { GET } from "./route";

const ORIGINAL_FETCH = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  delete process.env.EUNOMIA_WEB_TRACE_UPSTREAM_TIMEOUT_MS;
});

test("trace adapter forwards auth and preserves upstream payload", async () => {
  let seenAuthorization: string | null = null;
  let seenAccept: string | null = null;
  let seenUrl = "";

  globalThis.fetch = (async (requestInput: URL | RequestInfo, init?: RequestInit) => {
    seenUrl = String(requestInput);
    seenAuthorization =
      init?.headers && typeof init.headers === "object" && "authorization" in init.headers
        ? (init.headers as Record<string, string>).authorization
        : null;
    seenAccept =
      init?.headers && typeof init.headers === "object" && "accept" in init.headers
        ? (init.headers as Record<string, string>).accept
        : null;

    return new Response(JSON.stringify({ trace: { traceId: "trace-123" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const request = new Request("http://localhost:3000/api/traces/trace-123", {
    method: "GET",
    headers: {
      authorization: "Bearer demo-customer-001",
      accept: "application/json",
    },
  });

  const response = await GET(request, {
    params: Promise.resolve({ traceId: "trace-123" }),
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.ok(seenUrl.endsWith("/v1/traces/trace-123"));
  assert.equal(seenAuthorization, "Bearer demo-customer-001");
  assert.equal(seenAccept, "application/json");
  assert.deepEqual((await response.json()) as { trace: { traceId: string } }, {
    trace: { traceId: "trace-123" },
  });
});

test("trace adapter returns upstream unavailable when upstream times out", async () => {
  process.env.EUNOMIA_WEB_TRACE_UPSTREAM_TIMEOUT_MS = "100";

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

  const request = new Request("http://localhost:3000/api/traces/trace-123", {
    method: "GET",
    headers: {
      authorization: "Bearer demo-customer-001",
      accept: "application/json",
    },
  });

  const response = await GET(request, {
    params: Promise.resolve({ traceId: "trace-123" }),
  });

  assert.equal(response.status, 502);
  const payload = (await response.json()) as { error: string; upstreamUnavailable?: boolean };
  assert.equal(payload.error, "Trace upstream unavailable.");
  assert.equal(payload.upstreamUnavailable, true);
});

test("trace adapter URL-encodes trace ids", async () => {
  let seenUrl = "";

  globalThis.fetch = (async (requestInput: URL | RequestInfo) => {
    seenUrl = String(requestInput);
    return new Response(JSON.stringify({ trace: { traceId: "a/b?c" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const request = new Request("http://localhost:3000/api/traces/a%2Fb%3Fc", {
    method: "GET",
    headers: {
      authorization: "Bearer demo-customer-001",
      accept: "application/json",
    },
  });

  const response = await GET(request, {
    params: Promise.resolve({ traceId: "a/b?c" }),
  });

  assert.equal(response.status, 200);
  assert.ok(seenUrl.endsWith("/v1/traces/a%2Fb%3Fc"));
});

test("trace adapter answers are marked private, no-store, whatever the API says (issue #246)", async () => {
  for (const status of [200, 404]) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ trace: { traceId: "trace-123" } }), {
        status,
        headers: { "content-type": "application/json", "cache-control": "public, max-age=60" },
      })) as typeof fetch;

    const response = await GET(
      new Request("http://localhost:3000/api/traces/trace-123", {
        method: "GET",
        headers: { authorization: "Bearer demo-customer-001" },
      }),
      { params: Promise.resolve({ traceId: "trace-123" }) },
    );
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "private, no-store", String(status));
  }
});
