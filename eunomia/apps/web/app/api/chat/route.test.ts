import assert from "node:assert/strict";
import test from "node:test";
import { POST } from "./route";

const ORIGINAL_FETCH = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  delete process.env.EUNOMIA_WEB_CHAT_UPSTREAM_TIMEOUT_MS;
});

test("chat adapter rejects oversized request bodies", async () => {
  const largeBody = JSON.stringify({ message: "x".repeat(20_000) });
  const request = new Request("http://localhost:3000/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: largeBody,
  });

  const response = await POST(request);
  assert.equal(response.status, 413);
  const payload = (await response.json()) as { error: string };
  assert.match(payload.error, /exceeds 16384 bytes/i);
});

test("chat adapter default timeout allows classifier fallback window", async () => {
  globalThis.fetch = ((_requestInput: URL | RequestInfo, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const signal = init?.signal;
      if (!signal) {
        reject(new Error("Missing abort signal"));
        return;
      }

      const timeoutHandle = setTimeout(() => {
        resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }, 8_500);

      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timeoutHandle);
          reject(new DOMException("The operation was aborted", "AbortError"));
        },
        { once: true },
      );
    })) as typeof fetch;

  const request = new Request("http://localhost:3000/api/chat", {
    method: "POST",
    headers: {
      authorization: "Bearer demo-customer-001",
      "content-type": "application/json",
    },
    body: JSON.stringify({ message: "simulate balance request" }),
  });

  const response = await POST(request);
  assert.equal(response.status, 200);
  const payload = (await response.json()) as { ok: boolean };
  assert.equal(payload.ok, true);
});

test("chat adapter returns upstream unavailable when upstream times out", async () => {
  process.env.EUNOMIA_WEB_CHAT_UPSTREAM_TIMEOUT_MS = "100";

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

  const request = new Request("http://localhost:3000/api/chat", {
    method: "POST",
    headers: {
      authorization: "Bearer demo-customer-001",
      "content-type": "application/json",
    },
    body: JSON.stringify({ message: "what is my balance?" }),
  });

  const response = await POST(request);
  assert.equal(response.status, 502);
  const payload = (await response.json()) as { error: string; upstreamUnavailable?: boolean };
  assert.equal(payload.error, "Chat upstream unavailable.");
  assert.equal(payload.upstreamUnavailable, true);
});

test("chat adapter forwards auth/body and preserves upstream contract fields", async () => {
  let seenAuthorization: string | null = null;
  let seenBody = "";
  let seenContentType: string | null = null;
  let seenUrl = "";

  globalThis.fetch = (async (requestInput: URL | RequestInfo, init?: RequestInit) => {
    seenUrl = String(requestInput);
    seenAuthorization =
      init?.headers && typeof init.headers === "object" && "authorization" in init.headers
        ? (init.headers as Record<string, string>).authorization
        : null;
    seenContentType =
      init?.headers && typeof init.headers === "object" && "content-type" in init.headers
        ? (init.headers as Record<string, string>)["content-type"]
        : null;
    seenBody = typeof init?.body === "string" ? init.body : "";

    return new Response(
      JSON.stringify({
        reply: "ok",
        outcome: "reply_served",
        intent: "balance",
        policy: { decision: "allow" },
        toolCalled: "getAccountDetails",
        traceId: "upstream-trace-123",
      }),
      {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-trace-id": "upstream-trace-123",
        },
      },
    );
  }) as typeof fetch;

  const requestBody = { message: "what is my balance?" };
  const request = new Request("http://localhost:3000/api/chat", {
    method: "POST",
    headers: {
      authorization: "Bearer demo-customer-001",
      "content-type": "application/json",
    },
    body: JSON.stringify(requestBody),
  });

  const response = await POST(request);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-trace-id"), "upstream-trace-123");
  assert.equal(response.headers.get("content-type"), "application/json");

  const payload = (await response.json()) as {
    reply: string;
    outcome: string;
    traceId: string;
    toolCalled: string;
  };
  assert.equal(payload.reply, "ok");
  assert.equal(payload.outcome, "reply_served");
  assert.equal(payload.traceId, "upstream-trace-123");
  assert.equal(payload.toolCalled, "getAccountDetails");

  assert.ok(seenUrl.endsWith("/v1/chat"));
  assert.equal(seenAuthorization, "Bearer demo-customer-001");
  assert.equal(seenContentType, "application/json");
  assert.deepEqual(JSON.parse(seenBody) as { message: string }, requestBody);
});

test("chat adapter preserves upstream auth failures", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: "invalid bearer token" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;

  const request = new Request("http://localhost:3000/api/chat", {
    method: "POST",
    headers: {
      authorization: "Bearer invalid-token",
      "content-type": "application/json",
    },
    body: JSON.stringify({ message: "what is my balance?" }),
  });

  const response = await POST(request);
  assert.equal(response.status, 401);
  const payload = (await response.json()) as { error: string };
  assert.equal(payload.error, "invalid bearer token");
});

/** Roadmap 18: the maintenance banner needs the API's Retry-After, so the proxy passes it through. */
test("chat adapter passes a maintenance 503 through with its Retry-After", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ errorClass: "maintenance", reply: "down", retryable: true }), {
      status: 503,
      headers: { "content-type": "application/json", "retry-after": "3600" },
    })) as typeof fetch;
  const response = await POST(
    new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: { authorization: "Bearer demo-customer-001", "content-type": "application/json" },
      body: JSON.stringify({ message: "hi" }),
    }),
  );
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("retry-after"), "3600");
});

test("chat adapter forwards the Idempotency-Key and says when the API replayed a reply", async () => {
  let forwardedKey: string | undefined;
  globalThis.fetch = (async (_url: URL, init?: RequestInit) => {
    forwardedKey = new Headers(init?.headers).get("idempotency-key") ?? undefined;
    return new Response(JSON.stringify({ reply: "ok" }), {
      status: 200,
      headers: { "content-type": "application/json", "idempotent-replayed": "true" },
    });
  }) as typeof fetch;
  const response = await POST(
    new Request("http://localhost:3000/api/chat", {
      method: "POST",
      headers: {
        authorization: "Bearer demo-customer-001",
        "content-type": "application/json",
        "idempotency-key": "6f1c2a4e-1d1b-4c55-9b7e-2f5b8f1a0c33",
      },
      body: JSON.stringify({ message: "hi" }),
    }),
  );
  assert.equal(forwardedKey, "6f1c2a4e-1d1b-4c55-9b7e-2f5b8f1a0c33");
  assert.equal(response.headers.get("idempotent-replayed"), "true");
});

test("chat adapter waits longer than the API's 20 s turn deadline by default", async () => {
  let aborted = false;
  globalThis.fetch = ((_url: URL, init?: RequestInit) =>
    new Promise((resolve) => {
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      // Answered at 21 s: under the old 10 s default the browser saw a failure here.
      setTimeout(() => resolve(new Response("{}", { status: 200 })), 21_000);
    })) as typeof fetch;
  const { mock } = test;
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const pending = POST(
      new Request("http://localhost:3000/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "hi" }),
      }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(21_000);
    const response = await pending;
    assert.equal(response.status, 200);
    assert.equal(aborted, false);
  } finally {
    mock.timers.reset();
  }
});

/** Issue #246: the reply is one person's, so it is never kept by a browser or shared cache, whatever the API says. */
test("chat adapter marks every passed-back reply private, no-store (200 and a refusal)", async () => {
  for (const status of [200, 403]) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ reply: "ok" }), {
        status,
        headers: { "content-type": "application/json", "cache-control": "public, max-age=60" },
      })) as typeof fetch;
    const response = await POST(
      new Request("http://localhost:3000/api/chat", {
        method: "POST",
        headers: { authorization: "Bearer demo-customer-001", "content-type": "application/json" },
        body: JSON.stringify({ message: "hi" }),
      }),
    );
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
});
