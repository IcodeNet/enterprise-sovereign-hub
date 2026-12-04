import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { withTempDir } from "../shared/test-temp-dir.js";
import { ApprovalService } from "./service.js";
import { FileApprovalStore } from "./store.js";

const input = {
  customerId: "customer-001",
  actionType: "run_projection_simulation" as const,
  payload: { message: "run a projection simulation" },
  idempotencyKey: "chat:customer-001:run_projection_simulation:same-words",
};

/**
 * R1: the idempotency key protects against a double submit of one request.
 * It must not hand back a request a reviewer already rejected, or one that
 * expired: the customer is asking again, so it is a new request.
 */
test("a rejected approval is not reused: the same request again is a new pending approval", async () => {
  await withTempDir("eunomia-approval-r1-", async (dir) => {
    const service = new ApprovalService(new FileApprovalStore(join(dir, "approvals.json")));
    const first = await service.createPending(input);
    await service.decide({ approvalId: first.approvalId, decision: "rejected", decidedBy: "r" });
    const second = await service.createPending(input);
    assert.notEqual(second.approvalId, first.approvalId);
    assert.equal(second.status, "pending");
  });
});

test("an expired approval is not reused either", async () => {
  await withTempDir("eunomia-approval-r1-", async (dir) => {
    const service = new ApprovalService(new FileApprovalStore(join(dir, "approvals.json")), {
      approvalTtlSeconds: -1,
    });
    const first = await service.createPending(input);
    const second = await service.createPending(input);
    assert.notEqual(second.approvalId, first.approvalId);
  });
});

test("a double submit of a still-pending request returns the same approval", async () => {
  await withTempDir("eunomia-approval-r1-", async (dir) => {
    const service = new ApprovalService(new FileApprovalStore(join(dir, "approvals.json")));
    const first = await service.createPending(input);
    const again = await service.createPending(input);
    assert.equal(again.approvalId, first.approvalId);
  });
});

/**
 * R2: an approved action with no executor used to be recorded as
 * "executed" although nothing ran. That fails open: the customer and the
 * audit log are told something happened that did not.
 */
test("an approved action with no executor is failed, never executed", async () => {
  await withTempDir("eunomia-approval-r2-", async (dir) => {
    const service = new ApprovalService(new FileApprovalStore(join(dir, "approvals.json")));
    const pending = await service.createPending(input);
    await service.decide({ approvalId: pending.approvalId, decision: "approved", decidedBy: "r" });
    const executed = await service.executeIfApproved(pending.approvalId);
    assert.equal(executed?.status, "failed");
    assert.equal(
      executed?.executionResult,
      "not executed: no executor for run_projection_simulation",
    );
  });
});

test("start-up check: every approval action in the policy needs an executor", async () => {
  const { assertExecutorsCover, defaultApprovalExecutors } = await import("./executors.js");
  assert.throws(
    () =>
      assertExecutorsCover({ portfolio_spread: async () => ({ reply: "", title: "", rows: [] }) }),
    /no executor for approval action run_projection_simulation/,
  );
  assert.doesNotThrow(() => assertExecutorsCover(defaultApprovalExecutors()));
});

test("start-up: a server whose executors miss a policy action refuses to start", async () => {
  const { buildApp } = await import("../server.js");
  assert.throws(
    () =>
      buildApp({
        approvalExecutors: {
          portfolio_spread: async () => ({ reply: "", title: "", rows: [] }),
        },
      }),
    /no executor for approval action run_projection_simulation/,
  );
});
