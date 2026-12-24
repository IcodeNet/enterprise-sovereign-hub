/**
 * What POST /v1/approvals/:approvalId/decision tells the reviewer it did, as
 * `outcome` next to the record (review of PR #213, point B2): the reviewer
 * queue says this in words, so a 200 must not be read as "your decision
 * applied" when it did not. Also: closing a challenge without a note keeps
 * the note already written (point B4).
 *
 * Approvals and challenges are kept in record files in a temporary folder
 * (the stores a server uses without a database). Offline: no model.
 */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { ApprovalRecord } from "../approval/store.js";
import type { ChallengeRecord } from "../challenge/store.js";
import { buildApp } from "../server.js";
import { withoutEnv } from "../shared/test-env.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { realtimeEventBus } from "../realtime/event-bus.js";
import {
  decisionAnnouncement,
  decisionOutcome,
  decisionResult,
  publicApprovalView,
} from "./approval.js";
import { ApprovalService } from "../approval/service.js";

/** The one demo reviewer; its person id is "reviewer-001" (auth/demo-tokens.ts). */
const REVIEWER = { authorization: "Bearer demo-reviewer-001" };
const HOUR = 3_600_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

function approval(id: string, over: Partial<ApprovalRecord> = {}): ApprovalRecord {
  return {
    approvalId: id,
    customerId: "customer-001",
    // No executor can run this one yet, so approving it always ends as failed.
    actionType: "run_projection_simulation",
    payload: {},
    idempotencyKey: `test:${id}`,
    createdAt: iso(-HOUR),
    expiresAt: iso(HOUR),
    status: "pending",
    ...over,
  };
}

const PENDING = "11111111-1111-4111-8111-111111111111";
const EXPIRED = "22222222-2222-4222-8222-222222222222";
const RAN_BY_OTHER = "33333333-3333-4333-8333-333333333333";
const REJECTED_BY_ME_EARLIER = "44444444-4444-4444-8444-444444444444";
const CHALLENGE = "55555555-5555-4555-8555-555555555555";

type App = ReturnType<typeof buildApp>;

async function withApp(
  records: { approvals?: ApprovalRecord[]; challenges?: ChallengeRecord[] },
  run: (app: App) => Promise<void>,
): Promise<void> {
  await withoutEnv(["EUNOMIA_DATABASE_URL"], () =>
    withTempDir("eunomia-approval-decision-", async (dir) => {
      const approvalStorePath = join(dir, "approvals.json");
      const challengeStorePath = join(dir, "challenges.json");
      await writeFile(approvalStorePath, JSON.stringify({ records: records.approvals ?? [] }));
      await writeFile(challengeStorePath, JSON.stringify({ records: records.challenges ?? [] }));
      const app = buildApp({
        logger: false,
        approvalStorePath,
        challengeStorePath,
        traceStorePath: join(dir, "traces.json"),
        policyAuditPath: join(dir, "policy-audit.jsonl"),
      });
      try {
        await app.ready();
        await run(app);
      } finally {
        await app.close();
      }
    }),
  );
}

async function decide(app: App, id: string, decision: "approved" | "rejected") {
  const response = await app.inject({
    method: "POST",
    url: `/v1/approvals/${id}/decision`,
    headers: REVIEWER,
    payload: { decision },
  });
  assert.equal(response.statusCode, 200);
  return response.json() as { status: string; outcome: string };
}

test("each decision answer says what this call did, not only the record's status", async () => {
  await withApp(
    {
      approvals: [
        approval(PENDING),
        approval(EXPIRED, { expiresAt: iso(-1) }),
        approval(RAN_BY_OTHER, {
          actionType: "portfolio_spread",
          status: "executed",
          decidedBy: "reviewer-009",
          decidedAt: iso(-60_000),
        }),
        approval(REJECTED_BY_ME_EARLIER, {
          status: "rejected",
          decidedBy: "reviewer-001",
          decidedAt: iso(-60_000),
        }),
      ],
    },
    async (app) => {
      // Approved, but it cannot run: the reviewer must not be told it ran.
      assert.equal((await decide(app, PENDING, "approved")).outcome, "failed");
      const expired = await decide(app, EXPIRED, "approved");
      assert.equal(expired.status, "expired");
      assert.equal(expired.outcome, "expired");
      // Another reviewer approved and it ran: a stale Reject changes nothing and says so.
      const stale = await decide(app, RAN_BY_OTHER, "rejected");
      assert.equal(stale.status, "executed");
      assert.equal(stale.outcome, "already_decided");
      // This reviewer's own earlier decision, clicked again from an old list.
      const again = await decide(app, REJECTED_BY_ME_EARLIER, "rejected");
      assert.equal(again.outcome, "already_decided");
    },
  );
});

test("a fresh approve that fails reads failed; a second click reads already_decided", async () => {
  await withApp({ approvals: [approval(PENDING)] }, async (app) => {
    const first = await decide(app, PENDING, "approved");
    assert.equal(first.status, "failed");
    assert.equal(first.outcome, "failed");
    const second = await decide(app, PENDING, "rejected");
    assert.equal(second.status, "failed");
    assert.equal(second.outcome, "already_decided");
  });
});

test("a fresh reject reads rejected", async () => {
  await withApp({ approvals: [approval(PENDING)] }, async (app) => {
    const answer = await decide(app, PENDING, "rejected");
    assert.equal(answer.status, "rejected");
    assert.equal(answer.outcome, "rejected");
  });
});

const STUCK = "66666666-6666-4666-8666-666666666666";
/** The internal claim fields no answer may carry (issue #234). */
const CLAIM_FIELDS = ["executionClaimId", "executionStartedAt"] as const;

function assertNoClaimFields(answer: Record<string, unknown>, what: string): void {
  for (const field of CLAIM_FIELDS) {
    assert.equal(field in answer, false, `${what} must not carry ${field}`);
  }
}

test("publicApprovalView leaves out the claim fields and keeps the rest (issue #234)", () => {
  // Fixed times: two calls to approval() with clock-based times could fall in
  // different milliseconds and make the comparison below fail at random (#240).
  const fixed = {
    status: "executing" as const,
    createdAt: "2026-01-01T09:00:00.000Z",
    expiresAt: "2026-01-01T11:00:00.000Z",
  };
  const record = approval(STUCK, {
    ...fixed,
    executionStartedAt: "2026-01-01T09:59:00.000Z",
    executionClaimId: "claim-secret",
  });
  const view = publicApprovalView(record);
  assertNoClaimFields(view, "the view");
  assert.deepEqual(view, approval(STUCK, fixed));
  // The stored record is not changed.
  assert.equal(record.executionClaimId, "claim-secret");
});

test("the decision answer and GET /v1/approvals/:approvalId leave out the claim id (issue #234)", async () => {
  await withApp(
    {
      approvals: [
        approval(PENDING),
        approval(STUCK, {
          status: "executing",
          decidedBy: "reviewer-009",
          decidedAt: iso(-120_000),
          executionStartedAt: iso(-60_000),
          executionClaimId: "claim-of-another-server",
        }),
      ],
    },
    async (app) => {
      // A fresh approve: the claim is written, the run fails, the answer leaves it out.
      const approved = await decide(app, PENDING, "approved");
      assert.equal(approved.outcome, "failed");
      assertNoClaimFields(approved, "the decision answer");
      // A request another server holds: the answer still leaves its claim out.
      const stuck = await decide(app, STUCK, "rejected");
      assert.equal(stuck.outcome, "already_decided");
      assert.equal(stuck.status, "executing");
      assertNoClaimFields(stuck, "the decision answer");

      for (const id of [PENDING, STUCK]) {
        const response = await app.inject({
          method: "GET",
          url: `/v1/approvals/${id}`,
          headers: { authorization: "Bearer demo-customer-001" },
        });
        assert.equal(response.statusCode, 200);
        const record = response.json() as Record<string, unknown>;
        assert.equal(record.approvalId, id);
        assertNoClaimFields(record, "GET /v1/approvals/:approvalId");
        assert.equal(response.body.includes("claim-of-another-server"), false);
      }
    },
  );
});

test("decisionResult: a decision is this call's only when its own write applied (review of PR #225)", () => {
  const record = approval(PENDING, {
    status: "executed",
    decidedBy: "reviewer-001",
    decidedAt: "2026-12-24T10:00:00.000Z",
  });
  const call = { decision: "approved" as const, applied: true };
  assert.deepEqual(decisionResult(record, call), { outcome: "executed", madeByThisCall: true });
  // The same reviewer, the same decision and timestamps, but its write did not apply
  // (another server's call wrote first): not this call's.
  assert.deepEqual(decisionResult(record, { ...call, applied: false }), {
    outcome: "already_decided",
    madeByThisCall: false,
  });
  const rejected = { ...record, status: "rejected" as const };
  assert.deepEqual(decisionResult(rejected, { decision: "rejected", applied: true }), {
    outcome: "rejected",
    madeByThisCall: true,
  });
  assert.equal(
    decisionOutcome(rejected, { decision: "rejected", applied: false }),
    "already_decided",
  );
  // A reject never claims an approve's result, and the reverse.
  assert.equal(decisionOutcome(record, { decision: "rejected", applied: true }), "already_decided");
  assert.equal(decisionOutcome(rejected, call), "already_decided");
  // Approved and still running on a server: approved, not yet run.
  assert.equal(decisionOutcome({ ...record, status: "executing" }, call), "approved");
  assert.equal(decisionOutcome({ ...record, status: "approved" }, call), "approved");
  assert.equal(decisionOutcome({ ...record, status: "pending" }, call), "already_decided");
  // Expiry: told to every caller, credited only to the call whose write marked it expired.
  const expired = { ...record, status: "expired" as const };
  assert.deepEqual(decisionResult(expired, call), { outcome: "expired", madeByThisCall: true });
  assert.deepEqual(decisionResult(expired, { ...call, applied: false }), {
    outcome: "expired",
    madeByThisCall: false,
  });
});

test("decisionAnnouncement: the decision once, a run finished on a retry once, a repeat never", () => {
  const ran = approval(PENDING, { status: "executed" });
  const announce = (over: { madeByThisCall: boolean; completed: boolean }) =>
    decisionAnnouncement(ran, { decision: "rejected", ...over });
  // A retry whose decision did not apply but which finished the run: told, as approved.
  assert.equal(
    announce({ madeByThisCall: false, completed: true }),
    "Reviewer approved run_projection_simulation (executed)",
  );
  assert.equal(announce({ madeByThisCall: false, completed: false }), null);
  assert.equal(
    decisionAnnouncement(ran, { decision: "approved", madeByThisCall: true, completed: true }),
    "Reviewer approved run_projection_simulation (executed)",
  );
  // Issue #230: the call that decided but lost the run to another call tells nothing;
  // the call that finished the run tells it.
  assert.equal(
    decisionAnnouncement(ran, {
      decision: "approved",
      madeByThisCall: true,
      completed: false,
      runTakenElsewhere: true,
    }),
    null,
  );
  // A rejection or an expiry runs nothing, so the deciding call still tells it.
  assert.equal(
    decisionAnnouncement(approval(PENDING, { status: "rejected" }), {
      decision: "rejected",
      madeByThisCall: true,
      completed: false,
    }),
    "Reviewer rejected run_projection_simulation (rejected)",
  );
});

/**
 * Issue #230, item 2: the approve applies, but before that call runs the
 * request a retry (another click, or another server) finds it approved,
 * claims it and finishes the run. Before, the deciding call also sent
 * "approved … (executing)" or a second "(failed)" line; now only the call
 * that finished the run tells the feed, so it gets one line.
 */
test("a decision whose run another call finished: the feed gets one line, from the run", async () => {
  await withApp({ approvals: [approval(PENDING)] }, async (app) => {
    const original = ApprovalService.prototype.executeOnce;
    let retry: Promise<{ statusCode: number; body: { outcome?: string } }> | null = null;
    ApprovalService.prototype.executeOnce = async function (this: ApprovalService, id: string) {
      if (retry === null) {
        // The deciding call: another click arrives and runs the request first.
        retry = app
          .inject({
            method: "POST",
            url: `/v1/approvals/${PENDING}/decision`,
            headers: REVIEWER,
            payload: { decision: "approved" },
          })
          .then((r) => ({ statusCode: r.statusCode, body: r.json() as { outcome?: string } }));
        await retry;
      }
      return original.call(this, id);
    };
    try {
      let first: { statusCode: number; body: { outcome?: string; status?: string } } | null = null;
      const feed = await feedDuring("customer-001", async () => {
        const response = await decideRaw(app);
        first = { statusCode: response.statusCode, body: response.json() };
      });
      const second = await retry!;
      assert.equal(first!.statusCode, 200);
      assert.equal(first!.body.outcome, "failed");
      assert.equal(second.statusCode, 200);
      assert.equal(second.body.outcome, "already_decided");
      assert.deepEqual(feed, ["Reviewer approved run_projection_simulation (failed)"]);
    } finally {
      ApprovalService.prototype.executeOnce = original;
    }
  });
});

function decideRaw(app: App) {
  return app.inject({
    method: "POST",
    url: `/v1/approvals/${PENDING}/decision`,
    headers: REVIEWER,
    payload: { decision: "approved" },
  });
}

/** The lines the customer's live feed receives while `run` runs. */
async function feedDuring(customerId: string, run: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const stop = realtimeEventBus.subscribe(customerId, (event) => {
    if (event.type === "approval_decided") lines.push(event.message);
  });
  try {
    await run();
  } finally {
    stop();
  }
  return lines;
}

/**
 * Two decisions sent at the same time by the same reviewer on one waiting
 * request (review of PR #213, point N2: one reviewer with two tabs, or the
 * demo, where every reviewer shares one token). Exactly one call is credited
 * with the decision; the other is told `already_decided`, and the customer's
 * feed gets one line, from the decision that stands.
 */
for (const [first, second] of [
  ["rejected", "approved"],
  ["approved", "rejected"],
  ["approved", "approved"],
] as const) {
  test(`the same reviewer sending ${first} then ${second} at once: one is credited, the feed gets one line`, async () => {
    await withApp({ approvals: [approval(PENDING)] }, async (app) => {
      let answers: { status: string; outcome: string }[] = [];
      const feed = await feedDuring("customer-001", async () => {
        answers = await Promise.all([decide(app, PENDING, first), decide(app, PENDING, second)]);
      });
      // The request is decided once, by whichever call reached the decision step first.
      const final = answers[1]!.status;
      assert.equal(answers[0]!.status, final);
      const credited = answers.filter((answer) => answer.outcome !== "already_decided");
      assert.equal(credited.length, 1, JSON.stringify(answers));
      assert.equal(credited[0]!.outcome, final);
      const winner = answers[0]!.outcome === "already_decided" ? second : first;
      assert.equal(final, winner === "rejected" ? "rejected" : "failed");
      assert.deepEqual(feed, [`Reviewer ${winner} run_projection_simulation (${final})`]);
    });
  });
}

test("the customer's feed is told only by the call that decided (point N3)", async () => {
  await withApp(
    {
      approvals: [
        approval(PENDING),
        approval(RAN_BY_OTHER, {
          actionType: "portfolio_spread",
          status: "executed",
          decidedBy: "reviewer-009",
          decidedAt: iso(-60_000),
        }),
        approval(EXPIRED, { expiresAt: iso(-1) }),
      ],
    },
    async (app) => {
      const feed = await feedDuring("customer-001", async () => {
        assert.equal((await decide(app, PENDING, "rejected")).outcome, "rejected");
        // Clicked again, one after the other: no second line.
        assert.equal((await decide(app, PENDING, "rejected")).outcome, "already_decided");
        assert.equal((await decide(app, PENDING, "approved")).outcome, "already_decided");
        // Decided by someone else before: no line.
        assert.equal((await decide(app, RAN_BY_OTHER, "rejected")).outcome, "already_decided");
        // Too late: the first click marks it expired and says so once; the next adds nothing.
        assert.equal((await decide(app, EXPIRED, "approved")).outcome, "expired");
        assert.equal((await decide(app, EXPIRED, "approved")).outcome, "expired");
      });
      assert.deepEqual(feed, [
        "Reviewer rejected run_projection_simulation (rejected)",
        "Reviewer approved run_projection_simulation (expired)",
      ]);
    },
  );
});

test("a status change without a note keeps the reviewer note already written", async () => {
  const written: ChallengeRecord = {
    challengeId: CHALLENGE,
    customerId: "customer-002",
    traceId: "0f6b1c2d-0000-4000-8000-000000000001",
    reason: "incorrect-data",
    requestedAction: "correct",
    details: "The balance shown is wrong",
    status: "in_review",
    createdAt: iso(-HOUR),
    updatedAt: iso(-HOUR),
    reviewerNote: "Waiting on the bank",
    reviewedBy: "reviewer-009",
  };
  await withApp({ challenges: [written] }, async (app) => {
    const closed = await app.inject({
      method: "PATCH",
      url: `/v1/challenges/${CHALLENGE}/status`,
      headers: REVIEWER,
      payload: { status: "closed" },
    });
    assert.equal(closed.statusCode, 200);
    const body = closed.json() as ChallengeRecord;
    assert.equal(body.status, "closed");
    assert.equal(body.reviewerNote, "Waiting on the bank");
    // A note that is given still replaces the old one.
    const noted = await app.inject({
      method: "PATCH",
      url: `/v1/challenges/${CHALLENGE}/status`,
      headers: REVIEWER,
      payload: { status: "in_review", reviewerNote: "Bank replied" },
    });
    assert.equal((noted.json() as ChallengeRecord).reviewerNote, "Bank replied");
    // Optional point O3: a note of only spaces is refused, and cannot erase the note.
    for (const reviewerNote of ["   ", "  a  ", ""]) {
      const blank = await app.inject({
        method: "PATCH",
        url: `/v1/challenges/${CHALLENGE}/status`,
        headers: REVIEWER,
        payload: { status: "closed", reviewerNote },
      });
      assert.equal(blank.statusCode, 400, JSON.stringify(reviewerNote));
    }
    const kept = await app.inject({
      method: "GET",
      url: `/v1/challenges/${CHALLENGE}`,
      headers: REVIEWER,
    });
    assert.equal((kept.json() as ChallengeRecord).reviewerNote, "Bank replied");
  });
});

/**
 * Review of PR #225: the approve applies, then the store fails before the run
 * (the read in executeOnce), so that call answers 500 and tells the feed
 * nothing. A retry finds the request approved and finishes the run: it is not
 * the decision's call, but it is the run's, so the feed is told once. A third
 * click changes nothing and tells nothing.
 */
test("a run finished by a retry after a store failure is told once; a repeat tells nothing", async () => {
  await withApp({ approvals: [approval(PENDING)] }, async (app) => {
    const original = ApprovalService.prototype.executeOnce;
    let failures = 1;
    ApprovalService.prototype.executeOnce = async function (this: ApprovalService, id: string) {
      if (failures > 0) {
        failures -= 1;
        throw new Error("approval store unavailable");
      }
      return original.call(this, id);
    };
    try {
      const answers: { statusCode: number; outcome?: string; status?: string }[] = [];
      const feed = await feedDuring("customer-001", async () => {
        for (let n = 0; n < 3; n += 1) {
          const response = await app.inject({
            method: "POST",
            url: `/v1/approvals/${PENDING}/decision`,
            headers: REVIEWER,
            payload: { decision: "approved" },
          });
          const body = response.json() as { outcome?: string; status?: string };
          answers.push({ statusCode: response.statusCode, ...body });
        }
      });
      assert.equal(answers[0]!.statusCode, 500);
      assert.deepEqual(
        answers.slice(1).map((a) => [a.statusCode, a.status, a.outcome]),
        [
          [200, "failed", "already_decided"],
          [200, "failed", "already_decided"],
        ],
      );
      assert.deepEqual(feed, ["Reviewer approved run_projection_simulation (failed)"]);
    } finally {
      ApprovalService.prototype.executeOnce = original;
    }
  });
});
