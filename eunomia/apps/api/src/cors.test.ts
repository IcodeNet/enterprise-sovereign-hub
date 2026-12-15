/**
 * CORS (cross-origin resource sharing: the headers that tell a browser which
 * other web addresses may call this API) as the web app relies on it. These
 * pin the replies header by header, so an upgrade of @fastify/cors that
 * changes a default (as 11.0.0 did for the allowed methods) fails here
 * instead of in a customer's browser.
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { LightMyRequestResponse } from "fastify";
import { buildApp } from "./server.js";

const ALLOWED = "https://app.example.com";
const NOT_ALLOWED = "https://evil.example.com";

function corsHeaders(response: LightMyRequestResponse): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(response.headers).filter(([name]) => name.startsWith("access-control-")),
  );
}

async function withApp(run: (app: ReturnType<typeof buildApp>) => Promise<void>): Promise<void> {
  const app = buildApp({ allowedCorsOrigins: [ALLOWED] });
  try {
    await run(app);
  } finally {
    await app.close();
  }
}

test("CORS: a request from an allowed origin gets the origin back, the exposed headers and no credentials", async () => {
  await withApp(async (app) => {
    const response = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: ALLOWED },
    });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(corsHeaders(response), {
      "access-control-allow-origin": ALLOWED,
      "access-control-expose-headers": "retry-after, idempotent-replayed",
    });
    assert.equal(response.headers.vary, "Origin");
  });
});

test("CORS: a request from an origin not on the list gets no CORS headers at all", async () => {
  await withApp(async (app) => {
    const response = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: NOT_ALLOWED },
    });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(corsHeaders(response), {});
    assert.equal(response.headers.vary, "Origin");
  });
});

test("CORS: a request with no Origin header (not from a browser page) is served without allow-origin", async () => {
  await withApp(async (app) => {
    const response = await app.inject({ method: "GET", url: "/health" });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(corsHeaders(response), {
      "access-control-expose-headers": "retry-after, idempotent-replayed",
    });
  });
});

test("CORS preflight: an allowed origin may use every method the API serves, with the headers it asked for", async () => {
  await withApp(async (app) => {
    const response = await app.inject({
      method: "OPTIONS",
      url: "/v1/goal",
      headers: {
        origin: ALLOWED,
        "access-control-request-method": "PUT",
        "access-control-request-headers": "authorization,content-type",
      },
    });

    assert.equal(response.statusCode, 204);
    assert.deepEqual(corsHeaders(response), {
      "access-control-allow-origin": ALLOWED,
      "access-control-allow-methods": "GET,HEAD,PUT,PATCH,POST,DELETE",
      "access-control-allow-headers": "authorization,content-type",
      "access-control-expose-headers": "retry-after, idempotent-replayed",
    });
    // No allow-credentials header: browsers send no cookies cross-origin; sign-in is a bearer token.
    assert.equal(response.headers["access-control-allow-credentials"], undefined);
    assert.equal(response.headers.vary, "Origin, Access-Control-Request-Headers");
  });
});

test("CORS preflight: an origin not on the list gets a 404 and no CORS headers", async () => {
  await withApp(async (app) => {
    const response = await app.inject({
      method: "OPTIONS",
      url: "/v1/goal",
      headers: {
        origin: NOT_ALLOWED,
        "access-control-request-method": "PUT",
        "access-control-request-headers": "authorization,content-type",
      },
    });

    assert.equal(response.statusCode, 404);
    assert.deepEqual(corsHeaders(response), {});
  });
});

test("CORS preflight: an OPTIONS request without Access-Control-Request-Method is refused (strict preflight)", async () => {
  await withApp(async (app) => {
    const response = await app.inject({
      method: "OPTIONS",
      url: "/v1/goal",
      headers: { origin: ALLOWED },
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.headers["access-control-allow-methods"], undefined);
  });
});
