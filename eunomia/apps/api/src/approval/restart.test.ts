import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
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
