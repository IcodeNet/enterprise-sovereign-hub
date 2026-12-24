import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import {
  authenticateRealtimeRequest,
  createAuthenticateRequest,
  identityResolverFromEnv,
} from "./auth.js";
import { buildApp } from "../server.js";
import { withoutEnv } from "../shared/test-env.js";
import { withTempDir } from "../shared/test-temp-dir.js";

function createReply() {
  let statusCode: number | null = null;
  let payload: unknown = null;

  return {
    reply: {
      status(code: number) {
        statusCode = code;
        return {
          send(body: unknown) {
            payload = body;
          },
        };
      },
    },
    getStatusCode: () => statusCode,
    getPayload: () => payload,
  };
}

test("authenticateRealtimeRequest requires bearer header and does not accept query token", async () => {
  const tracker = createReply();
  const request = {
    headers: {},
    query: { token: "demo-customer-001" },
  };

  await authenticateRealtimeRequest(request as never, tracker.reply as never);

  assert.equal(tracker.getStatusCode(), 401);
  assert.deepEqual(tracker.getPayload(), { error: "missing bearer token" });
});

test("authenticateRealtimeRequest accepts valid bearer token", async () => {
  const tracker = createReply();
  const request: {
    headers: { authorization: string };
    query: Record<string, never>;
    user?: unknown;
  } = {
    headers: { authorization: "Bearer demo-customer-001" },
    query: {},
  };

  await authenticateRealtimeRequest(request as never, tracker.reply as never);

  assert.equal(tracker.getStatusCode(), null);
  assert.deepEqual(request.user, {
    customerId: "customer-001",
    tokenId: "demo-customer-001",
    role: "customer",
  });
});

test("should attach the identity returned by an injected resolver", async () => {
  const tracker = createReply();
  const identity = {
    customerId: "customer-123",
    tokenId: "subject-123",
    role: "reviewer" as const,
  };
  const authenticate = createAuthenticateRequest({
    resolve: async () => identity,
  });
  const request: {
    headers: { authorization: string };
    user?: unknown;
  } = {
    headers: { authorization: "Bearer signed-token" },
  };

  await authenticate(request as never, tracker.reply as never);

  assert.equal(tracker.getStatusCode(), null);
  assert.deepEqual(request.user, identity);
});

test("should reject a token when the injected resolver cannot identify it", async () => {
  const tracker = createReply();
  const authenticate = createAuthenticateRequest({ resolve: async () => null });
  const request = { headers: { authorization: "Bearer invalid-token" } };

  await authenticate(request as never, tracker.reply as never);

  assert.equal(tracker.getStatusCode(), 401);
  assert.deepEqual(tracker.getPayload(), { error: "invalid bearer token" });
});

/**
 * Design review section 2: an identity service that is down must never let a
 * request through, and must not look like a bad token either. Unknown token:
 * 401. Resolver throws (unavailable): 503 auth_unavailable, with the
 * catalogue's wording and nothing of the internal error.
 */
test("auth: an unavailable identity service answers 503, never 401 and never 200", async () => {
  const Fastify = (await import("fastify")).default;
  const app = Fastify();
  const down = createAuthenticateRequest({
    resolve: async () => {
      throw new Error("identity db timeout at 10.0.0.12");
    },
  });
  const unknown = createAuthenticateRequest({ resolve: async () => null });
  app.get("/down", { preHandler: down }, async () => ({ ok: true }));
  app.get("/unknown", { preHandler: unknown }, async () => ({ ok: true }));
  try {
    const downResponse = await app.inject({
      method: "GET",
      url: "/down",
      headers: { authorization: "Bearer some-token" },
    });
    assert.equal(downResponse.statusCode, 503);
    const body = downResponse.json() as { errorClass?: string; reply?: string };
    assert.equal(body.errorClass, "auth_unavailable");
    assert.equal(body.reply, "We can't confirm it's you right now. Please try again shortly.");
    assert.doesNotMatch(downResponse.body, /10\.0\.0\.12|timeout/);

    const unknownResponse = await app.inject({
      method: "GET",
      url: "/unknown",
      headers: { authorization: "Bearer some-token" },
    });
    assert.equal(unknownResponse.statusCode, 401);
  } finally {
    await app.close();
  }
});

/** Names every plain JavaScript object has; none of them is a configured token. */
const NAMES_NOT_IN_THE_LIST = [
  "constructor",
  "__proto__",
  "toString",
  "hasOwnProperty",
  "valueOf",
  "prototype",
];

test("the token list refuses tokens that are not entries in the list", async () => {
  const { resolver } = identityResolverFromEnv({
    NODE_ENV: "test",
    EUNOMIA_AUTH_TOKENS_JSON: JSON.stringify({
      "private-token-001": { customerId: "customer-001", role: "customer" },
    }),
  });
  for (const name of NAMES_NOT_IN_THE_LIST) {
    assert.equal(await resolver.resolve(name), null, `${name} is not a token in the list`);
  }
  assert.deepEqual(await resolver.resolve("private-token-001"), {
    customerId: "customer-001",
    tokenId: "private-token-001",
    role: "customer",
  });
});

test("GET /v1/goal answers 401 for tokens that are not entries in the list, 200 for a real one", async () => {
  await withoutEnv(["EUNOMIA_DATABASE_URL"], () =>
    withTempDir("eunomia-auth-list-", async (dir) => {
      const app = buildApp({
        logger: false,
        approvalStorePath: join(dir, "approvals.json"),
        challengeStorePath: join(dir, "challenges.json"),
        traceStorePath: join(dir, "traces.json"),
        policyAuditPath: join(dir, "policy-audit.jsonl"),
      });
      try {
        for (const name of NAMES_NOT_IN_THE_LIST) {
          const response = await app.inject({
            method: "GET",
            url: "/v1/goal",
            headers: { authorization: `Bearer ${name}` },
          });
          assert.equal(response.statusCode, 401, `${name} is refused`);
          assert.deepEqual(response.json(), { error: "invalid bearer token" });
        }
        const real = await app.inject({
          method: "GET",
          url: "/v1/goal",
          headers: { authorization: "Bearer demo-customer-001" },
        });
        assert.equal(real.statusCode, 200);
      } finally {
        await app.close();
      }
    }),
  );
});
