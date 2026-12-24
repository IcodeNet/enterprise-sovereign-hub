import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { withTempDir } from "../shared/test-temp-dir.js";
import { ApprovalService } from "./service.js";
import {
  FileApprovalStore,
  JsonApprovalRepository,
  type ApprovalRecord,
  type ApprovalStore,
} from "./store.js";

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

/**
 * Approvals kept in memory, with a pause on every read and write so that two
 * services working at once interleave (as two servers would).
 */
const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

function memoryApprovalStore(): ApprovalStore & { records: ApprovalRecord[] } {
  const store = {
    records: [] as ApprovalRecord[],
    async list() {
      await pause();
      return store.records.map((r) => ({ ...r }));
    },
    async save(records: ApprovalRecord[]) {
      await pause();
      store.records = records.map((r) => ({ ...r }));
    },
  };
  return store;
}

/** An executor that counts its runs and takes a moment, so a second caller arrives meanwhile. */
function countingExecutors() {
  const counter = { runs: 0 };
  const executors = {
    run_projection_simulation: async () => {
      counter.runs += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { reply: "ran", title: "ran", rows: [] };
    },
  };
  return { counter, executors };
}

for (const shared of ["the same store object", "the same repository"] as const) {
  test(`two services on ${shared}, both running an approved action at once: it runs exactly once`, async () => {
    const store = memoryApprovalStore();
    const { counter, executors } = countingExecutors();
    const repository = new JsonApprovalRepository(store);
    const backing = shared === "the same repository" ? repository : store;
    const services = [
      new ApprovalService(backing, { executors }),
      new ApprovalService(backing, { executors }),
    ];
    const pending = await services[0]!.createPending(input);
    await services[0]!.decide({
      approvalId: pending.approvalId,
      decision: "approved",
      decidedBy: "r",
    });

    const results = await Promise.all(
      [0, 1, 0, 1].map((n) => services[n]!.executeOnce(pending.approvalId)),
    );
    assert.equal(counter.runs, 1, "the executor ran once");
    assert.equal(results.filter((r) => r.completed).length, 1, "one call finished the run");
    const final = await services[1]!.get(pending.approvalId);
    assert.equal(final?.status, "executed");
    assert.ok(final?.executionStartedAt, "the claim's time is kept");
  });
}

test("two services deciding at once: exactly one decision applies, and expiry applies once", async () => {
  const store = memoryApprovalStore();
  const services = [new ApprovalService(store), new ApprovalService(store)];
  const pending = await services[0]!.createPending(input);
  const decided = await Promise.all(
    (["approved", "rejected", "approved", "rejected"] as const).map((decision, n) =>
      services[n % 2]!.decideWithResult({
        approvalId: pending.approvalId,
        decision,
        decidedBy: `reviewer-${n}`,
      }),
    ),
  );
  assert.equal(decided.filter((d) => d.applied).length, 1);
  const winner = decided.find((d) => d.applied)!.record!;
  for (const d of decided) assert.equal(d.record?.decidedBy, winner.decidedBy);

  const late = [
    new ApprovalService(store, { approvalTtlSeconds: -1 }),
    new ApprovalService(store, { approvalTtlSeconds: -1 }),
  ];
  const old = await late[0]!.createPending({ ...input, idempotencyKey: "expired-key-1234" });
  const expired = await Promise.all(
    [0, 1].map((n) =>
      late[n]!.decideWithResult({
        approvalId: old.approvalId,
        decision: "approved",
        decidedBy: "r",
      }),
    ),
  );
  assert.deepEqual(
    expired.map((d) => d.record?.status),
    ["expired", "expired"],
  );
  assert.equal(expired.filter((d) => d.applied).length, 1);
});

/**
 * A server that stops after claiming: the claim is written, the result never
 * is. The request stays "executing" with the claim's time, and no later call
 * runs it again (it may have run; only a person can tell).
 */
test("a claim whose result was never recorded stays executing and is not run again", async () => {
  const store = memoryApprovalStore();
  const { counter, executors } = countingExecutors();
  const errors: string[] = [];
  const service = new ApprovalService(store, {
    executors,
    log: { error: (_obj, msg) => errors.push(msg) },
  });
  const pending = await service.createPending(input);
  await service.decide({ approvalId: pending.approvalId, decision: "approved", decidedBy: "r" });

  // The store fails on the write that would record the result.
  const save = store.save.bind(store);
  store.save = async (records) => {
    if (records.some((r) => r.status === "executed")) throw new Error("store unavailable");
    return save(records);
  };
  await assert.rejects(() => service.executeOnce(pending.approvalId), /store unavailable/);
  store.save = save;
  assert.equal(counter.runs, 1);
  assert.match(errors.join("\n"), /stays executing and is not run again/);

  const again = await new ApprovalService(store, { executors }).executeOnce(pending.approvalId);
  assert.equal(again.completed, false);
  assert.equal(again.record?.status, "executing");
  assert.ok(again.record?.executionStartedAt);
  assert.equal(counter.runs, 1, "not run again");
});

/**
 * Issue #230, item 5: the result is written only while the stored claim is
 * this call's own. Here another claim replaces it while the action runs (as
 * a "release a stuck claim" tool would): the result is not written, and the
 * call says so in the log and does not report the run as completed.
 */
test("the result is not written when the claim is no longer this call's own", async () => {
  const store = memoryApprovalStore();
  const errors: string[] = [];
  const service = new ApprovalService(store, {
    executors: {
      run_projection_simulation: async () => {
        store.records = store.records.map((r) => ({ ...r, executionClaimId: "someone-else" }));
        return { reply: "ran", title: "ran", rows: [] };
      },
    },
    log: { error: (_obj, msg) => errors.push(msg) },
  });
  const pending = await service.createPending(input);
  await service.decide({ approvalId: pending.approvalId, decision: "approved", decidedBy: "r" });
  const ran = await service.executeOnce(pending.approvalId);
  assert.equal(ran.completed, false);
  assert.equal(ran.record?.status, "executing");
  assert.equal(ran.record?.executionClaimId, "someone-else");
  assert.match(errors.join("\n"), /no longer holds this server's claim/);
});

/**
 * Issue #230, item 4: a recorded run logs one line with the approval id, the
 * action type and the outcome, and nothing from the customer's request.
 */
test("a recorded run logs its approval id, action type and outcome only", async () => {
  const store = memoryApprovalStore();
  const { executors } = countingExecutors();
  const lines: { obj: object; msg: string }[] = [];
  const service = new ApprovalService(store, {
    executors,
    log: { error: () => undefined, info: (obj, msg) => lines.push({ obj, msg }) },
  });
  const pending = await service.createPending(input);
  await service.decide({ approvalId: pending.approvalId, decision: "approved", decidedBy: "r" });
  const ran = await service.executeOnce(pending.approvalId);
  assert.equal(ran.completed, true);
  assert.ok(ran.record?.executionClaimId, "the claim id is kept with the record");
  assert.deepEqual(lines, [
    {
      obj: {
        approvalId: pending.approvalId,
        actionType: "run_projection_simulation",
        outcome: "executed",
      },
      msg: "approved action's result recorded",
    },
  ]);
});

/** Records claimed before the claim id existed still update as before (no claim id asked). */
test("a record without a claim id still takes a write that asks for none", async () => {
  const store = memoryApprovalStore();
  const repository = new JsonApprovalRepository(store);
  const old: ApprovalRecord = {
    approvalId: "old-1",
    customerId: "customer-001",
    actionType: "run_projection_simulation",
    payload: {},
    idempotencyKey: "old-key-1",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    status: "executing",
    executionStartedAt: new Date().toISOString(),
  };
  await repository.insert(old);
  const refused = await repository.update({ ...old, status: "executed" }, "executing", "mine");
  assert.equal(refused.applied, false);
  const applied = await repository.update({ ...old, status: "executed" }, "executing");
  assert.equal(applied.applied, true);
});
