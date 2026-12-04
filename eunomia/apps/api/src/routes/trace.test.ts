import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { buildApp } from "../server.js";
import { withTempDir } from "../shared/test-temp-dir.js";

async function withApp(fn: (app: ReturnType<typeof buildApp>) => Promise<void>): Promise<void> {
  await withTempDir("eunomia-api-trace-test-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
    });

    try {
      await fn(app);
    } finally {
      await app.close();
    }
  });
}

async function createTrace(app: ReturnType<typeof buildApp>, token: string): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/v1/chat",
    headers: { authorization: `Bearer ${token}` },
    payload: { message: "show my balance" },
  });

  assert.equal(response.statusCode, 200);
  return (response.json() as { traceId: string }).traceId;
}

test("customer can fetch own trace by id", async () => {
  await withApp(async (app) => {
    const traceId = await createTrace(app, "demo-customer-001");

    const response = await app.inject({
      method: "GET",
      url: `/v1/traces/${traceId}`,
      headers: { authorization: "Bearer demo-customer-001" },
    });

    assert.equal(response.statusCode, 200);
    const body = response.json() as {
      trace: {
        traceId: string;
        customerId: string;
        outcome: string;
        policyDecision: "allow" | "deny" | null;
        degradationReason: string | null;
      };
    };

    assert.equal(body.trace.traceId, traceId);
    assert.equal(body.trace.customerId, "customer-001");
    assert.equal(body.trace.outcome, "reply_served");
    assert.equal(body.trace.policyDecision, "allow");
    assert.equal(body.trace.degradationReason, null);
  });
});

test("customer cannot fetch another customer's trace", async () => {
  await withApp(async (app) => {
    const traceId = await createTrace(app, "demo-customer-001");

    const response = await app.inject({
      method: "GET",
      url: `/v1/traces/${traceId}`,
      headers: { authorization: "Bearer demo-customer-002" },
    });

    assert.equal(response.statusCode, 404);
  });
});

test("reviewer can fetch customer trace", async () => {
  await withApp(async (app) => {
    const traceId = await createTrace(app, "demo-customer-001");

    const response = await app.inject({
      method: "GET",
      url: `/v1/traces/${traceId}`,
      headers: { authorization: "Bearer demo-reviewer-001" },
    });

    assert.equal(response.statusCode, 200);
    const body = response.json() as { trace: { traceId: string; customerId: string } };
    assert.equal(body.trace.traceId, traceId);
    assert.equal(body.trace.customerId, "customer-001");
  });
});

test("trace route validates trace id format", async () => {
  await withApp(async (app) => {
    const response = await app.inject({
      method: "GET",
      url: "/v1/traces/not-a-uuid",
      headers: { authorization: "Bearer demo-customer-001" },
    });

    assert.equal(response.statusCode, 400);
    const body = response.json() as { error: string };
    assert.equal(body.error, "invalid trace id");
  });
});
