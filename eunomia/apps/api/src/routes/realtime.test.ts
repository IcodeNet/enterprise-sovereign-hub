import assert from "node:assert/strict";
import net from "node:net";
import { realtimeEventBus } from "../realtime/event-bus.js";
import test from "node:test";
import { buildApp } from "../server.js";
import type { LiveStreamLimits } from "../realtime/live-stream.js";

test("realtime stream rejects query-token auth without bearer header", async () => {
  const app = buildApp();
  try {
    const response = await app.inject({
      method: "GET",
      url: "/v1/realtime/stream?token=demo-customer-001",
    });

    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.json(), { error: "missing bearer token" });
  } finally {
    await app.close();
  }
});

test("realtime stream rejects invalid bearer token", async () => {
  const app = buildApp();
  try {
    const response = await app.inject({
      method: "GET",
      url: "/v1/realtime/stream",
      headers: { authorization: "Bearer invalid-token" },
    });

    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.json(), { error: "invalid bearer token" });
  } finally {
    await app.close();
  }
});

test("realtime stream CORS preflight allows Authorization header", async () => {
  const app = buildApp();
  try {
    const response = await app.inject({
      method: "OPTIONS",
      url: "/v1/realtime/stream",
      headers: {
        origin: "http://localhost:3000",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization",
      },
    });

    assert.equal(response.statusCode, 204);
    assert.equal(response.headers["access-control-allow-origin"], "http://localhost:3000");
    assert.match(String(response.headers["access-control-allow-headers"] ?? ""), /authorization/i);
  } finally {
    await app.close();
  }
});

test("realtime stream accepts valid bearer token and sends connected event", async () => {
  const app = buildApp();
  try {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    if (!address || typeof address === "string") {
      throw new Error("failed to resolve test server address");
    }

    const abortController = new AbortController();
    const response = await fetch(`http://127.0.0.1:${address.port}/v1/realtime/stream`, {
      headers: { authorization: "Bearer demo-customer-001" },
      signal: abortController.signal,
    });

    assert.equal(response.status, 200);
    assert.match(String(response.headers.get("content-type") ?? ""), /text\/event-stream/i);
    abortController.abort();
  } finally {
    await app.close();
  }
});

test("realtime stream response omits CORS allow-origin for unconfigured origin", async () => {
  const app = buildApp({ allowedCorsOrigins: ["https://app.example.com"] });
  try {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    if (!address || typeof address === "string") {
      throw new Error("failed to resolve test server address");
    }

    const abortController = new AbortController();
    const response = await fetch(`http://127.0.0.1:${address.port}/v1/realtime/stream`, {
      headers: {
        authorization: "Bearer demo-customer-001",
        origin: "https://evil.example.com",
      },
      signal: abortController.signal,
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    abortController.abort();
  } finally {
    await app.close();
  }
});

test("realtime stream response includes CORS allow-origin for configured origin", async () => {
  const app = buildApp({ allowedCorsOrigins: ["https://app.example.com"] });
  try {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address();
    if (!address || typeof address === "string") {
      throw new Error("failed to resolve test server address");
    }

    const abortController = new AbortController();
    const response = await fetch(`http://127.0.0.1:${address.port}/v1/realtime/stream`, {
      headers: {
        authorization: "Bearer demo-customer-001",
        origin: "https://app.example.com",
      },
      signal: abortController.signal,
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "https://app.example.com");
    assert.match(String(response.headers.get("vary") ?? ""), /origin/i);
    abortController.abort();
  } finally {
    await app.close();
  }
});

test("closing the server ends open live-event streams, so a graceful stop is not held up", async () => {
  const app = buildApp();
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("no test server address");
  const client = new AbortController();
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/v1/realtime/stream`, {
      headers: { authorization: "Bearer demo-customer-001" },
      signal: client.signal,
    });
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    await reader.read();
    // A stream never ends by itself; without the close step app.close() waits for it.
    const limitMs = 2_000;
    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      app.close().then(() => "closed"),
      new Promise<string>((resolve) => (timer = setTimeout(() => resolve("still open"), limitMs))),
    ]);
    clearTimeout(timer);
    assert.equal(outcome, "closed");
    // The client sees the stream end.
    let done = false;
    while (!done) done = (await reader.read()).done;
  } finally {
    // If the server did not end the stream, the client does, so the test fails
    // at its assertion instead of hanging the run until it is killed.
    client.abort();
    await app.close();
  }
});

/* ---- E11 item 6 (doc 19): limits for the live-event stream ---- */

/** The longest a limit test waits for the server to notice something, so a failure cannot hang the run. */
const LIMIT_TEST_WAIT_MS = 3_000;

/** A server with small stream limits, and a helper that opens streams against it. */
async function withLimitedServer(
  limits: Partial<LiveStreamLimits>,
  run: (
    open: (token: string) => Promise<{ response: Response; close: () => void }>,
  ) => Promise<void>,
): Promise<void> {
  const app = buildApp({ realtimeStreamLimits: limits });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("no test server address");
  const clients: AbortController[] = [];
  const open = async (token: string) => {
    const client = new AbortController();
    clients.push(client);
    const response = await fetch(`http://127.0.0.1:${address.port}/v1/realtime/stream`, {
      headers: { authorization: `Bearer ${token}` },
      signal: client.signal,
    });
    return { response, close: () => client.abort() };
  };
  try {
    await run(open);
  } finally {
    for (const client of clients) client.abort();
    await app.close();
  }
}

test("a customer over the per-customer stream cap is refused with 429 and Retry-After", async () => {
  await withLimitedServer({ perCustomer: 2, total: 10 }, async (open) => {
    assert.equal((await open("demo-customer-001")).response.status, 200);
    assert.equal((await open("demo-customer-001")).response.status, 200);
    const refused = (await open("demo-customer-001")).response;
    assert.equal(refused.status, 429);
    assert.match(refused.headers.get("retry-after") ?? "", /^[1-9][0-9]*$/);
    const body = (await refused.json()) as { errorClass: string; retryable: boolean };
    assert.equal(body.errorClass, "stream_limited");
    assert.equal(body.retryable, true);
    // Another customer is not affected by the first one's cap.
    assert.equal((await open("demo-customer-002")).response.status, 200);
  });
});

test("the overall stream cap refuses everyone once it is reached", async () => {
  await withLimitedServer({ perCustomer: 5, total: 2 }, async (open) => {
    assert.equal((await open("demo-customer-001")).response.status, 200);
    assert.equal((await open("demo-customer-002")).response.status, 200);
    const refused = (await open("demo-customer-003")).response;
    assert.equal(refused.status, 429);
    assert.match(refused.headers.get("retry-after") ?? "", /^[1-9][0-9]*$/);
  });
});

test("closing a stream frees its slot for a new one", async () => {
  await withLimitedServer({ perCustomer: 1, total: 1 }, async (open) => {
    const first = await open("demo-customer-001");
    assert.equal(first.response.status, 200);
    assert.equal((await open("demo-customer-001")).response.status, 429);
    first.close();
    // The server notices the closed connection a moment later; ask again until then.
    const giveUpAt = Date.now() + LIMIT_TEST_WAIT_MS;
    let status = 0;
    while (Date.now() < giveUpAt) {
      status = (await open("demo-customer-001")).response.status;
      if (status === 200) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(status, 200, "the closed stream's slot was never freed");
  });
});

test("a stream is ended at its maximum age, and its slot is freed for the reconnect", async () => {
  await withLimitedServer({ perCustomer: 1, total: 1, maxAgeMs: 100 }, async (open) => {
    const first = await open("demo-customer-001");
    assert.equal(first.response.status, 200);
    const reader = first.response.body!.getReader();
    const giveUp = setTimeout(() => first.close(), LIMIT_TEST_WAIT_MS);
    try {
      let done = false;
      while (!done) done = (await reader.read()).done;
    } finally {
      clearTimeout(giveUp);
    }
    // The client reconnects, as the web app's stream reader does when a stream ends.
    assert.equal((await open("demo-customer-001")).response.status, 200);
  });
});

test("a client that stops reading has its connection closed by the server, not left open", async () => {
  const app = buildApp({
    realtimeStreamLimits: { drainWaitMs: 100, maxUnsentBytes: 256 * 1024 },
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("no test server address");
  // Watch the server's side of every connection, to see whether it really closes.
  const serverSockets: net.Socket[] = [];
  app.server.on("connection", (socket: net.Socket) => serverSockets.push(socket));
  const client = net.connect(address.port, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => client.once("connect", () => resolve()));
    client.write(
      "GET /v1/realtime/stream HTTP/1.1\r\nHost: localhost\r\n" +
        "Authorization: Bearer demo-customer-001\r\n\r\n",
    );
    // Read just the answer's first bytes, then stop reading for good.
    await new Promise<void>((resolve) => client.once("data", () => resolve()));
    client.pause();
    assert.equal(serverSockets.length, 1);
    const serverSocket = serverSockets[0]!;
    const closed = new Promise<boolean>((resolve) => {
      serverSocket.once("close", () => resolve(true));
      setTimeout(() => resolve(false), LIMIT_TEST_WAIT_MS);
    });
    // Big events fill the network buffers in front of the paused reader.
    const big = "x".repeat(64 * 1024);
    for (let i = 0; i < 400 && !serverSocket.destroyed; i += 1) {
      realtimeEventBus.publish({
        type: "turn_received",
        customerId: "customer-001",
        timestamp: new Date().toISOString(),
        message: big,
      });
    }
    assert.equal(await closed, true, "the server kept the slow reader's connection open");
  } finally {
    client.destroy();
    await app.close();
  }
});
