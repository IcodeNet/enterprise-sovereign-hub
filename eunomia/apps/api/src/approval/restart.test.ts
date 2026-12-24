import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";
import { buildApp } from "../server.js";
import { withTempDir } from "../shared/test-temp-dir.js";

test("pending approval survives app restart", async () => {
  await withTempDir("eunomia-approval-restart-", async (dir) => {
    const storePath = join(dir, "approvals.json");

    const app1 = buildApp({ approvalStorePath: storePath });
    const created = await app1.inject({
      method: "POST",
      url: "/v1/approvals/request",
      headers: { authorization: "Bearer demo-customer-001" },
      payload: { actionType: "run_projection_simulation", payload: { scenario: "base" } },
    });
    assert.equal(created.statusCode, 200);
    const body = created.json() as { approvalId: string };
    await app1.close();

    const app2 = buildApp({ approvalStorePath: storePath });
    const readBack = await app2.inject({
      method: "GET",
      url: `/v1/approvals/${body.approvalId}`,
      headers: { authorization: "Bearer demo-customer-001" },
    });

    assert.equal(readBack.statusCode, 200);
    const record = readBack.json() as { status: string };
    assert.equal(record.status, "pending");

    await app2.close();
  });
});

/**
 * Issue #230, item 3: a request left "executing" by a server that stopped is
 * warned about when the next server starts; it is left as it is.
 */
test("a server starting on a request stuck in executing logs a warning and leaves it", async () => {
  await withTempDir("eunomia-approval-restart-", async (dir) => {
    const storePath = join(dir, "approvals.json");
    const claimedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const stuck = {
      approvalId: "66666666-6666-4666-8666-666666666666",
      customerId: "customer-001",
      actionType: "run_projection_simulation",
      payload: {},
      idempotencyKey: "stuck-key-1",
      createdAt: claimedAt,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      status: "executing",
      executionStartedAt: claimedAt,
    };
    await writeFile(storePath, JSON.stringify({ records: [stuck] }));
    const logs: string[] = [];
    const app = buildApp({
      approvalStorePath: storePath,
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      logger: {
        level: "warn",
        stream: new Writable({
          write(chunk: Buffer, _encoding, done) {
            logs.push(chunk.toString());
            done();
          },
        }),
      },
    });
    try {
      await app.ready();
      for (let n = 0; n < 50 && !logs.some((l) => l.includes("stuck in executing")); n += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const line = logs.find((l) => l.includes("stuck in executing"));
      assert.ok(line, logs.join("\n"));
      assert.equal((JSON.parse(line) as { stuckExecuting: number }).stuckExecuting, 1);
      const readBack = await app.inject({
        method: "GET",
        url: `/v1/approvals/${stuck.approvalId}`,
        headers: { authorization: "Bearer demo-customer-001" },
      });
      assert.equal((readBack.json() as { status: string }).status, "executing");
    } finally {
      await app.close();
    }
  });
});
