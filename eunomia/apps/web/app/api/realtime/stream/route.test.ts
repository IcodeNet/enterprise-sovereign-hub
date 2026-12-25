import assert from "node:assert/strict";
import test from "node:test";
import { GET } from "./route";

const ORIGINAL_FETCH = globalThis.fetch;
const encoder = new TextEncoder();

test.afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  delete process.env.EUNOMIA_WEB_UPSTREAM_TIMEOUT_MS;
});

const call = (init: RequestInit = {}) =>
  new Request("http://localhost:3000/api/realtime/stream", init);

type Seen = { url: string; headers: Record<string, string>; signal?: AbortSignal | null };

/** A fake API whose stream stays open until the test closes it. */
function stubOpenStream() {
  const seen: Seen[] = [];
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let upstreamCancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      upstreamCancelled = true;
    },
  });
  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    seen.push({
      url: String(input),
      headers: { ...(init?.headers as Record<string, string>) },
      signal: init?.signal,
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  return {
    seen,
    send: (text: string) => controller.enqueue(encoder.encode(text)),
    close: () => controller.close(),
    cancelled: () => upstreamCancelled,
  };
}

test("each event reaches the browser while the API's stream is still open", async () => {
  const upstream = stubOpenStream();
  const response = await GET(call());
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
  assert.equal(response.headers.get("cache-control"), "private, no-store, no-transform");
  assert.equal(response.headers.get("x-accel-buffering"), "no");
  assert.equal(response.headers.get("connection"), "keep-alive");
  assert.equal(response.headers.get("content-encoding"), null);

  const reader = response.body!.getReader();
  const decoder = new TextDecoder();

  upstream.send("event: connected\ndata: one\n\n");
  const first = await reader.read(); // the API has not finished: nothing has closed yet
  assert.equal(first.done, false);
  assert.equal(decoder.decode(first.value), "event: connected\ndata: one\n\n");

  upstream.send("event: turn\ndata: two\n\n");
  const second = await reader.read();
  assert.equal(decoder.decode(second.value), "event: turn\ndata: two\n\n");

  upstream.close();
  assert.equal((await reader.read()).done, true);
});

test("only the authorization and accept headers go to the API, at the fixed path", async () => {
  const upstream = stubOpenStream();
  const response = await GET(
    call({
      headers: {
        authorization: "Bearer demo-customer-001",
        accept: "text/event-stream",
        cookie: "session=secret",
        "x-forwarded-for": "10.0.0.1",
        "idempotency-key": "abc",
      },
    }),
  );
  assert.equal(new URL(upstream.seen[0].url).pathname, "/v1/realtime/stream");
  assert.deepEqual(upstream.seen[0].headers, {
    authorization: "Bearer demo-customer-001",
    accept: "text/event-stream",
  });
  await response.body!.cancel();
});

test("when the browser goes away the API call is stopped", async () => {
  const upstream = stubOpenStream();
  const browser = new AbortController();
  const response = await GET(call({ signal: browser.signal }));
  const upstreamSignal = upstream.seen[0].signal!;
  assert.equal(upstreamSignal.aborted, false);
  browser.abort();
  assert.equal(upstreamSignal.aborted, true);
  await response.body!.cancel().catch(() => undefined);
});

test("closing the response in the browser closes the API's stream", async () => {
  const upstream = stubOpenStream();
  const response = await GET(call());
  await response.body!.cancel();
  assert.equal(upstream.cancelled(), true);
});

test("the API's status and error body come back unchanged (401, 403, 500)", async () => {
  for (const status of [401, 403, 500]) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "nope" }), {
        status,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    const response = await GET(call({ headers: { authorization: "Bearer bad" } }));
    assert.equal(response.status, status);
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.deepEqual(await response.json(), { error: "nope" });
  }
});

test("a refusal over the stream caps keeps its 429 and Retry-After, so the page knows how long to wait", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ errorClass: "stream_limited", retryable: true }), {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "5" },
    })) as typeof fetch;
  const response = await GET(call({ headers: { authorization: "Bearer demo-customer-001" } }));
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "5");
});

test("an unreachable API gives 502 with upstreamUnavailable", async () => {
  globalThis.fetch = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  const response = await GET(call());
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: "Realtime stream upstream unavailable.",
    upstreamUnavailable: true,
  });
});

test("an API that never sends its headers is given up on after the connect timeout (502)", async () => {
  process.env.EUNOMIA_WEB_UPSTREAM_TIMEOUT_MS = "100";
  globalThis.fetch = ((_input: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("x", "AbortError")));
    })) as typeof fetch;
  const response = await GET(call());
  assert.equal(response.status, 502);
});

test("the connect timeout does not cut an open stream", async () => {
  process.env.EUNOMIA_WEB_UPSTREAM_TIMEOUT_MS = "100";
  const upstream = stubOpenStream();
  const response = await GET(call());
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(upstream.seen[0].signal!.aborted, false);
  upstream.send("data: late\n\n");
  const chunk = await response.body!.getReader().read();
  assert.equal(new TextDecoder().decode(chunk.value), "data: late\n\n");
  await response.body!.cancel().catch(() => undefined);
});

/** Issue #246: the events are one person's, so no browser or shared cache may keep them, whatever the API says. */
test("every passed-back answer is marked private, no-store, no-transform (200 and a refusal)", async () => {
  for (const status of [200, 403]) {
    globalThis.fetch = (async () =>
      new Response(status === 200 ? "event: connected\ndata: one\n\n" : '{"error":"nope"}', {
        status,
        headers: {
          "content-type": status === 200 ? "text/event-stream" : "application/json",
          "cache-control": "public, max-age=60",
        },
      })) as typeof fetch;
    const response = await GET(call({ headers: { authorization: "Bearer demo-customer-001" } }));
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "private, no-store, no-transform");
    await response.body?.cancel();
  }
});
