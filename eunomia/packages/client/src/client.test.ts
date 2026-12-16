import assert from "node:assert/strict";
import test from "node:test";
import { parseRetryAfter } from "./errors.js";
import { createEunomiaClient, EunomiaApiError } from "./index.js";

const KEY = "eu_pk_secret-value-for-tests";

type Seen = { url: URL; method: string; headers: Headers; body: string | undefined };

/** A fake fetch that records the request and answers with what it is given. */
function fake(respond: () => Response) {
  const seen: Seen[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    seen.push({
      url: new URL(String(url)),
      method: String(init?.method),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    return respond();
  };
  return { seen, fetchImpl };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

test("a request carries the platform key, asks for JSON and sends a JSON body", async () => {
  const { seen, fetchImpl } = fake(() => json(201, { id: "c-1" }));
  const client = createEunomiaClient({
    baseUrl: "http://example.test/",
    platformKey: KEY,
    fetch: fetchImpl,
  });
  const result = await client.startConversation({ id: "c-1", customer_id: "u-1", channel: "api" });
  assert.deepEqual(result, { id: "c-1" });
  const request = seen[0]!;
  assert.equal(request.method, "POST");
  assert.equal(request.url.href, "http://example.test/public/v1/conversations");
  assert.equal(request.headers.get("authorization"), `Bearer ${KEY}`);
  assert.equal(request.headers.get("content-type"), "application/json");
  assert.equal(request.headers.get("accept"), "application/json");
  assert.deepEqual(JSON.parse(request.body!), { id: "c-1", customer_id: "u-1", channel: "api" });
});

test("a read has no body and no content type; ids are escaped; the query is added", async () => {
  const { seen, fetchImpl } = fake(() => json(200, {}));
  const client = createEunomiaClient({
    baseUrl: "http://example.test",
    platformKey: KEY,
    fetch: fetchImpl,
  });
  await client.getConversation("a/b c");
  await client.getWrite("w-1", { customer_id: "u 1" });
  assert.equal(seen[0]!.url.pathname, "/public/v1/conversations/a%2Fb%20c");
  assert.equal(seen[0]!.body, undefined);
  assert.equal(seen[0]!.headers.get("content-type"), null);
  assert.equal(seen[1]!.url.pathname, "/public/v1/writes/w-1");
  assert.equal(seen[1]!.url.searchParams.get("customer_id"), "u 1");
});

test("an API error becomes EunomiaApiError with status, body and the trace id", async () => {
  const body = {
    code: "resource_exhausted",
    message: "This key is over its limit.",
    details: { trace_id: "trace-123", retryable: true },
  };
  const { fetchImpl } = fake(() => json(429, body));
  const client = createEunomiaClient({
    baseUrl: "http://example.test",
    platformKey: KEY,
    fetch: fetchImpl,
  });
  await assert.rejects(client.sendMessage("c-1", { id: "m-1", body: "hi" }), (error) => {
    assert.ok(error instanceof EunomiaApiError);
    assert.equal(error.status, 429);
    assert.equal(error.code, "resource_exhausted");
    assert.deepEqual(error.body, body);
    assert.equal(error.requestId, "trace-123");
    assert.equal(error.retryable, true);
    assert.equal(error.operation, "sendMessage");
    return true;
  });
});

test("without a trace id in the body the request id header is used", async () => {
  const { fetchImpl } = fake(() =>
    json(
      404,
      { code: "not_found", message: "No such conversation.", details: {} },
      { "x-request-id": "req-9" },
    ),
  );
  const client = createEunomiaClient({
    baseUrl: "http://example.test",
    platformKey: KEY,
    fetch: fetchImpl,
  });
  await assert.rejects(client.getConversation("nope"), (error) => {
    assert.ok(error instanceof EunomiaApiError);
    assert.equal(error.requestId, "req-9");
    assert.equal(error.retryable, false);
    return true;
  });
});

test("Retry-After on 409, 429 and 503 is exposed as retryAfterSeconds", async () => {
  const cases = [
    { status: 409, code: "already_exists", retryAfter: "1" },
    { status: 429, code: "resource_exhausted", retryAfter: "17" },
    { status: 503, code: "unavailable", retryAfter: "5" },
  ];
  for (const { status, code, retryAfter } of cases) {
    const { fetchImpl } = fake(() =>
      json(
        status,
        { code, message: "Try again later.", details: { retryable: true } },
        { "retry-after": retryAfter },
      ),
    );
    const client = createEunomiaClient({
      baseUrl: "http://example.test",
      platformKey: KEY,
      fetch: fetchImpl,
    });
    await assert.rejects(client.sendMessage("c-1", { id: "m-1", body: "hi" }), (error) => {
      assert.ok(error instanceof EunomiaApiError);
      assert.equal(error.status, status);
      assert.equal(error.retryAfterSeconds, Number(retryAfter), String(status));
      return true;
    });
  }
});

test("retryAfterSeconds is also read from a reply not in the API's shape, and is undefined without the header", async () => {
  const { fetchImpl } = fake(
    () => new Response("<html>Busy</html>", { status: 503, headers: { "retry-after": "30" } }),
  );
  const client = createEunomiaClient({
    baseUrl: "http://example.test",
    platformKey: KEY,
    fetch: fetchImpl,
  });
  await assert.rejects(client.getConversation("c-1"), (error) => {
    assert.ok(error instanceof EunomiaApiError);
    assert.equal(error.code, "unreadable_error");
    assert.equal(error.retryAfterSeconds, 30);
    return true;
  });
  const plain = createEunomiaClient({
    baseUrl: "http://example.test",
    platformKey: KEY,
    fetch: fake(() => json(404, { code: "not_found", message: "No.", details: {} })).fetchImpl,
  });
  await assert.rejects(plain.getConversation("c-1"), (error) => {
    assert.ok(error instanceof EunomiaApiError);
    assert.equal(error.retryAfterSeconds, undefined);
    return true;
  });
});

test("parseRetryAfter reads seconds or a date and ignores anything else", () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z");
  assert.equal(parseRetryAfter("5", now), 5);
  assert.equal(parseRetryAfter(" 0 ", now), 0);
  assert.equal(parseRetryAfter("Wed, 16 Dec 2026 12:00:10 GMT", now), 10);
  assert.equal(parseRetryAfter("Wed, 16 Dec 2026 11:59:00 GMT", now), 0, "a past date is 0");
  for (const bad of [null, "", "-1", "1.5", "soon", "1e3", "99999999999999999999", "2026-12-16"]) {
    assert.equal(parseRetryAfter(bad, now), undefined, String(bad));
  }
});

test("an answer that is not the API's error shape is still a typed error", async () => {
  const { fetchImpl } = fake(() => new Response("<html>Bad gateway</html>", { status: 502 }));
  const client = createEunomiaClient({
    baseUrl: "http://example.test",
    platformKey: KEY,
    fetch: fetchImpl,
  });
  await assert.rejects(client.finishConversation("c-1"), (error) => {
    assert.ok(error instanceof EunomiaApiError);
    assert.equal(error.status, 502);
    assert.equal(error.code, "unreadable_error");
    assert.equal(error.body, undefined);
    return true;
  });
});

test("a connection failure is a typed error with status 0 and the cause kept", async () => {
  const client = createEunomiaClient({
    baseUrl: "http://example.test",
    platformKey: KEY,
    fetch: async () => {
      throw new TypeError("fetch failed");
    },
  });
  await assert.rejects(client.getConversation("c-1"), (error) => {
    assert.ok(error instanceof EunomiaApiError);
    assert.equal(error.status, 0);
    assert.equal(error.code, "network_error");
    assert.ok(error.cause instanceof TypeError);
    return true;
  });
});

test("the platform key never appears in an error, even if the server echoes it", async () => {
  const { fetchImpl } = fake(() =>
    json(401, { code: "unauthenticated", message: `Bad key ${KEY}`, details: {} }),
  );
  const client = createEunomiaClient({
    baseUrl: "http://example.test",
    platformKey: KEY,
    fetch: fetchImpl,
  });
  await assert.rejects(client.getConversation("c-1"), (error) => {
    assert.ok(error instanceof EunomiaApiError);
    assert.ok(!error.message.includes(KEY));
    assert.ok(!JSON.stringify(error.message).includes(KEY));
    return true;
  });
});

test("a missing base address or key is refused up front", () => {
  assert.throws(() => createEunomiaClient({ baseUrl: "", platformKey: KEY }), TypeError);
  assert.throws(
    () => createEunomiaClient({ baseUrl: "http://x.test", platformKey: " " }),
    TypeError,
  );
});

test('an empty, "." or ".." id is refused before any request is sent', async () => {
  let sent = 0;
  const client = createEunomiaClient({
    baseUrl: "http://api.example.test",
    platformKey: "key-123",
    fetch: (async () => {
      sent += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch,
  });
  for (const id of ["", ".", ".."]) {
    await assert.rejects(client.getConversation(id), TypeError, JSON.stringify(id));
  }
  assert.equal(sent, 0);
});
