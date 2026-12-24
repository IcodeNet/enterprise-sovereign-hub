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
import { decisionOutcome } from "./approval.js";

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

test("decisionOutcome: only a decision by this reviewer at or after the call is this call's", () => {
  const askedAt = Date.parse("2026-12-24T10:00:00.000Z");
  const record = approval(PENDING, {
    status: "executed",
    decidedBy: "reviewer-001",
    decidedAt: "2026-12-24T10:00:00.000Z",
  });
  assert.equal(decisionOutcome(record, "reviewer-001", askedAt), "executed");
  assert.equal(decisionOutcome(record, "reviewer-002", askedAt), "already_decided");
  assert.equal(decisionOutcome(record, "reviewer-001", askedAt + 1), "already_decided");
  assert.equal(
    decisionOutcome({ ...record, decidedAt: undefined }, "reviewer-001", askedAt),
    "already_decided",
  );
  assert.equal(decisionOutcome({ ...record, status: "expired" }, "x", askedAt), "expired");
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
  });
});
