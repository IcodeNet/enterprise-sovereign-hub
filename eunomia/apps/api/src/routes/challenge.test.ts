import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { buildApp } from "../server.js";
import { withTempDir } from "../shared/test-temp-dir.js";

async function withApp(fn: (app: ReturnType<typeof buildApp>) => Promise<void>): Promise<void> {
  await withTempDir("eunomia-api-challenge-test-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
    });
    try {
      await fn(app);
    } finally {
      await app.close();
    }
  });
}

async function createTrace(app: ReturnType<typeof buildApp>, token: string): Promise<string> {
  const chat = await app.inject({
    method: "POST",
    url: "/v1/chat",
    headers: { authorization: `Bearer ${token}` },
    payload: { message: "show my balance" },
  });
  assert.equal(chat.statusCode, 200);
  return (chat.json() as { traceId: string }).traceId;
}

test("customer can file challenge and fetch it", async () => {
  await withApp(async (app) => {
    const traceId = await createTrace(app, "demo-customer-001");

    const create = await app.inject({
      method: "POST",
      url: "/v1/challenges",
      headers: { authorization: "Bearer demo-customer-001" },
      payload: {
        traceId,
        reason: "incorrect-data",
        requestedAction: "correct",
        details: "Balance shown does not match expected amount.",
      },
    });

    assert.equal(create.statusCode, 201);
    const created = create.json() as {
      challengeId: string;
      status: string;
      traceId: string;
      created: boolean;
    };
    assert.equal(created.status, "open");
    assert.equal(created.traceId, traceId);
    assert.equal(created.created, true);

    const list = await app.inject({
      method: "GET",
      url: "/v1/challenges",
      headers: { authorization: "Bearer demo-customer-001" },
    });

    assert.equal(list.statusCode, 200);
    const listed = list.json() as { items: Array<{ challengeId: string }> };
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0]?.challengeId, created.challengeId);

    const get = await app.inject({
      method: "GET",
      url: `/v1/challenges/${created.challengeId}`,
      headers: { authorization: "Bearer demo-customer-001" },
    });

    assert.equal(get.statusCode, 200);
  });
});

test("challenge requires trace to exist in same customer scope", async () => {
  await withApp(async (app) => {
    const invalidTrace = "11111111-1111-4111-8111-111111111111";

    const create = await app.inject({
      method: "POST",
      url: "/v1/challenges",
      headers: { authorization: "Bearer demo-customer-001" },
      payload: {
        traceId: invalidTrace,
        reason: "missing-context",
        requestedAction: "human-review",
      },
    });

    assert.equal(create.statusCode, 404);
  });
});

test("challenge create is idempotent and returns 200 on duplicate", async () => {
  await withApp(async (app) => {
    const traceId = await createTrace(app, "demo-customer-001");

    const first = await app.inject({
      method: "POST",
      url: "/v1/challenges",
      headers: { authorization: "Bearer demo-customer-001" },
      payload: {
        traceId,
        reason: "needs-human-review",
        requestedAction: "human-review",
        details: "First details",
      },
    });

    assert.equal(first.statusCode, 201);
    const firstBody = first.json() as { challengeId: string };

    const second = await app.inject({
      method: "POST",
      url: "/v1/challenges",
      headers: { authorization: "Bearer demo-customer-001" },
      payload: {
        traceId,
        reason: "needs-human-review",
        requestedAction: "human-review",
        details: "Updated details",
      },
    });

    assert.equal(second.statusCode, 200);
    const secondBody = second.json() as { challengeId: string; created: boolean };
    assert.equal(secondBody.challengeId, firstBody.challengeId);
    assert.equal(secondBody.created, false);
  });
});

test("customer cannot fetch another customer's challenge", async () => {
  await withApp(async (app) => {
    const traceId = await createTrace(app, "demo-customer-001");

    const create = await app.inject({
      method: "POST",
      url: "/v1/challenges",
      headers: { authorization: "Bearer demo-customer-001" },
      payload: {
        traceId,
        reason: "missing-context",
        requestedAction: "human-review",
        details: "Please escalate to human support.",
      },
    });

    assert.equal(create.statusCode, 201);
    const challengeId = (create.json() as { challengeId: string }).challengeId;

    const theirs = await app.inject({
      method: "GET",
      url: `/v1/challenges/${challengeId}`,
      headers: { authorization: "Bearer demo-customer-002" },
    });
    const missing = await app.inject({
      method: "GET",
      url: `/v1/challenges/${randomUUID()}`,
      headers: { authorization: "Bearer demo-customer-002" },
    });

    // 404 ("not found"), not 403 ("forbidden"): another customer's challenge
    // answers exactly like one that does not exist, so its id is not confirmed.
    assert.equal(theirs.statusCode, 404);
    assert.equal(theirs.body, missing.body);
    assert.deepEqual(theirs.json(), { error: "challenge not found" });
  });
});

test("reviewer can update challenge status", async () => {
  await withApp(async (app) => {
    const traceId = await createTrace(app, "demo-customer-001");

    const create = await app.inject({
      method: "POST",
      url: "/v1/challenges",
      headers: { authorization: "Bearer demo-customer-001" },
      payload: {
        traceId,
        reason: "incorrect-data",
        requestedAction: "correct",
      },
    });

    const challengeId = (create.json() as { challengeId: string }).challengeId;

    const update = await app.inject({
      method: "PATCH",
      url: `/v1/challenges/${challengeId}/status`,
      headers: { authorization: "Bearer demo-reviewer-001" },
      payload: { status: "in_review", reviewerNote: "Investigating evidence" },
    });

    assert.equal(update.statusCode, 200);
    const body = update.json() as { status: string; reviewedBy: string; reviewerNote?: string };
    assert.equal(body.status, "in_review");
    assert.equal(body.reviewedBy, "reviewer-001");
    assert.match(body.reviewerNote ?? "", /Investigating/);
  });
});

test("reviewer status update validates allowed status values", async () => {
  await withApp(async (app) => {
    const traceId = await createTrace(app, "demo-customer-001");

    const create = await app.inject({
      method: "POST",
      url: "/v1/challenges",
      headers: { authorization: "Bearer demo-customer-001" },
      payload: {
        traceId,
        reason: "incorrect-data",
        requestedAction: "correct",
      },
    });

    const challengeId = (create.json() as { challengeId: string }).challengeId;

    const invalid = await app.inject({
      method: "PATCH",
      url: `/v1/challenges/${challengeId}/status`,
      headers: { authorization: "Bearer demo-reviewer-001" },
      payload: { status: "resolved" },
    });

    assert.equal(invalid.statusCode, 400);

    const validClosed = await app.inject({
      method: "PATCH",
      url: `/v1/challenges/${challengeId}/status`,
      headers: { authorization: "Bearer demo-reviewer-001" },
      payload: { status: "closed", reviewerNote: "Case closed" },
    });

    assert.equal(validClosed.statusCode, 200);
    const body = validClosed.json() as { status: string };
    assert.equal(body.status, "closed");
  });
});
