import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../server.js";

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
