import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { loadSampleData, savingsStore } from "@eunomia/tools";
import { withTempDir } from "../shared/test-temp-dir.js";
import { defaultApprovalExecutors } from "./executors.js";
import { ApprovalService } from "./service.js";
import { FileApprovalStore } from "./store.js";

const consent = {
  consentId: "consent-1",
  type: "portfolio-spread",
  version: "portfolio-spread/v1",
  riskProfile: "balanced",
  includeIsa: false,
  recordedAt: "2026-11-02T10:00:00.000Z",
};

async function withService(
  run: (service: ApprovalService) => Promise<void>,
  executors = defaultApprovalExecutors(null),
) {
  await withTempDir("eunomia-approvals-", async (dir) => {
    const service = new ApprovalService(new FileApprovalStore(join(dir, "approvals.json")), {
      executors,
    });
    await run(service);
  });
}

async function approve(service: ApprovalService, payload: Record<string, unknown>) {
  const pending = await service.createPending({
    customerId: "customer-001",
    actionType: "portfolio_spread",
    payload,
    idempotencyKey: `key-${Math.random()}`,
  });
  await service.decide({
    approvalId: pending.approvalId,
    decision: "approved",
    decidedBy: "reviewer-001",
  });
  return service.executeIfApproved(pending.approvalId);
}

test("an approved spread runs with the recorded consent, and its figures come from the tool", async () => {
  await withService(async (service) => {
    const executed = await approve(service, { message: "Spread my savings", consent });
    assert.equal(executed?.status, "executed");
    const result = executed?.result;
    assert.ok(result);
    assert.match(result.reply, /^A reviewer has checked this\./);
    assert.match(result.reply, /balanced profile/);
    assert.match(result.reply, /not a recommendation of which product is best for you/);
    assert.match(result.reply, /£\d/);
    assert.equal(result.rows.find((row) => row.label === "Consent")?.value, "portfolio-spread/v1");
  });
});

test("without a recorded consent the spread is never run: the approval fails closed", async () => {
  await withService(async (service) => {
    const executed = await approve(service, { message: "Spread my savings" });
    assert.equal(executed?.status, "failed");
    assert.equal(executed?.result, undefined);
    assert.match(executed?.executionResult ?? "", /no recorded consent/);
  });
});

test("an approved projection fails closed until a projection tool exists", async () => {
  await withService(async (service) => {
    const pending = await service.createPending({
      customerId: "customer-001",
      actionType: "run_projection_simulation",
      payload: {},
      idempotencyKey: "key-sim",
    });
    await service.decide({ approvalId: pending.approvalId, decision: "approved", decidedBy: "r" });
    const executed = await service.executeIfApproved(pending.approvalId);
    assert.equal(executed?.status, "failed");
    assert.equal(
      executed?.executionResult,
      "not executed: projection simulation is not available yet",
    );
  });
});

test("on a platform that sends its own data, the spread and its product names come from it", async () => {
  const sample = loadSampleData();
  // A fictional platform: the same holdings, its own name for each product.
  const platform = savingsStore({
    ...sample,
    products: sample.products.map((p) => ({ ...p, name: `Harbour ${p.productId}` })),
  });
  const asked: string[] = [];
  const executors = defaultApprovalExecutors((customerId) => {
    asked.push(customerId);
    return async () => platform;
  });
  await withService(async (service) => {
    const executed = await approve(service, { message: "Spread my savings", consent });
    assert.equal(executed?.status, "executed");
    const lines = executed?.result?.reply.split("\n").filter((l) => l.startsWith("• ")) ?? [];
    assert.ok(lines.length > 0);
    for (const line of lines) assert.match(line, /^• Harbour /);
    assert.deepEqual(asked, ["customer-001"]);
  }, executors);
});
