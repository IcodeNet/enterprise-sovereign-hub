/**
 * The reviewer queue's route, GET /v1/dev/review-queue (E09, issue #10; doc
 * 23, section 3, item 5): who may read it, what it lists, and that each entry
 * holds only its allowlisted fields.
 *
 * Approvals and challenges are kept in record files in a temporary folder
 * (the stores a server uses without a database); the PostgreSQL read is
 * tested in approval/postgres-approval-repository.test.ts. Offline: no model.
 */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { assertNoSecret } from "../admin/test-secret-check.js";
import type { ApprovalRecord } from "../approval/store.js";
import type { ChallengeRecord } from "../challenge/store.js";
import { buildApp } from "../server.js";
import { withoutEnv } from "../shared/test-env.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { challengeRef } from "../admin/review-queue-view.js";
import { challengeReference } from "./challenge.js";
import {
  APPROVAL_FIELDS,
  CHALLENGE_FIELDS,
  QUEUE_LIMIT,
  REQUEST_TEXT_LIMIT,
  REVIEW_QUEUE_ROUTE,
  reviewQueueView,
  type ReviewQueueView,
} from "./dev-review-queue.js";

const CUSTOMER = { authorization: "Bearer demo-customer-001" };
const REVIEWER = { authorization: "Bearer demo-reviewer-001" };
const URL_PATH = REVIEW_QUEUE_ROUTE.split(" ")[1]!;

/** A made-up value of a secret's shape, kept in a field the answer must leave out. */
const HIDDEN = "sk-reviewqueuetest0000000000";

const HOUR = 3_600_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

function approval(id: string, over: Partial<ApprovalRecord> = {}): ApprovalRecord {
  return {
    approvalId: id,
    customerId: "customer-001",
    actionType: "portfolio_spread",
    payload: {
      message: "Spread my savings across my accounts",
      consent: { consentId: HIDDEN, type: "portfolio", version: "v1" },
    },
    idempotencyKey: `web:customer-001:portfolio_spread:${HIDDEN}`,
    createdAt: iso(-2 * HOUR),
    expiresAt: iso(HOUR),
    status: "pending",
    ...over,
  };
}

function challenge(id: string, over: Partial<ChallengeRecord> = {}): ChallengeRecord {
  return {
    challengeId: id,
    customerId: "customer-002",
    traceId: "0f6b1c2d-0000-4000-8000-000000000001",
    reason: "incorrect-data",
    requestedAction: "correct",
    details: "The balance shown is wrong",
    status: "open",
    createdAt: iso(-3 * HOUR),
    updatedAt: iso(-3 * HOUR),
    reviewerNote: `note ${HIDDEN}`,
    ...over,
  };
}

const A_OLD = "11111111-1111-4111-8111-111111111111";
const A_NEW = "22222222-2222-4222-8222-222222222222";
const A_EXPIRED = "33333333-3333-4333-8333-333333333333";
const A_DECIDED = "44444444-4444-4444-8444-444444444444";
const C_OPEN = "55555555-5555-4555-8555-555555555555";
const C_IN_REVIEW = "66666666-6666-4666-8666-666666666666";
const C_CLOSED = "77777777-7777-4777-8777-777777777777";

type App = ReturnType<typeof buildApp>;

/** A server with these approvals and challenges in its record files, and no database. */
async function withApp(
  records: { approvals?: ApprovalRecord[]; challenges?: ChallengeRecord[]; raw?: string },
  run: (app: App) => Promise<void>,
): Promise<void> {
  await withoutEnv(["EUNOMIA_DATABASE_URL"], () =>
    withTempDir("eunomia-dev-review-queue-", async (dir) => {
      const approvalStorePath = join(dir, "approvals.json");
      const challengeStorePath = join(dir, "challenges.json");
      await writeFile(
        approvalStorePath,
        records.raw ?? JSON.stringify({ records: records.approvals ?? [] }),
      );
      await writeFile(challengeStorePath, JSON.stringify({ records: records.challenges ?? [] }));
      const app = buildApp({
        logger: false,
        devTools: true,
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

const SEEDED = {
  approvals: [
    approval(A_NEW, { createdAt: iso(-1 * HOUR) }),
    approval(A_OLD, { createdAt: iso(-2 * HOUR), payload: { message: "x".repeat(900) } }),
    approval(A_EXPIRED, { expiresAt: iso(-1) }),
    approval(A_DECIDED, { status: "rejected", decidedBy: "reviewer-001" }),
  ],
  challenges: [
    challenge(C_IN_REVIEW, { status: "in_review", createdAt: iso(-1 * HOUR) }),
    challenge(C_OPEN),
    challenge(C_CLOSED, { status: "closed" }),
  ],
};

test("a customer is refused 403 with nothing else, and no sign-in is 401", async () => {
  await withApp(SEEDED, async (app) => {
    const refused = await app.inject({ method: "GET", url: URL_PATH, headers: CUSTOMER });
    assert.equal(refused.statusCode, 403);
    assert.deepEqual(refused.json(), { error: "reviewer role required" });
    const anonymous = await app.inject({ method: "GET", url: URL_PATH });
    assert.equal(anonymous.statusCode, 401);
  });
});

test("a reviewer sees live pending approvals and open challenges, oldest first, field by field", async () => {
  await withApp(SEEDED, async (app) => {
    const response = await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER });
    assert.equal(response.statusCode, 200);
    const view = response.json() as ReviewQueueView;

    // Expired and decided requests are not waiting for anyone; closed challenges neither.
    assert.deepEqual(
      view.approvals.items.map((a) => a.approvalId),
      [A_OLD, A_NEW],
    );
    assert.deepEqual(
      view.challenges.items.map((c) => c.challengeId),
      [C_OPEN, C_IN_REVIEW],
    );
    assert.equal(view.approvals.more, false);
    assert.equal(view.challenges.more, false);

    for (const item of view.approvals.items) assert.deepEqual(Object.keys(item), APPROVAL_FIELDS);
    for (const item of view.challenges.items) assert.deepEqual(Object.keys(item), CHALLENGE_FIELDS);

    const [old, recent] = view.approvals.items;
    assert.equal(old!.reference, A_OLD.slice(0, 8));
    assert.equal(old!.consentRecorded, false);
    assert.equal(old!.requestText, `${"x".repeat(REQUEST_TEXT_LIMIT)}…`);
    assert.equal(recent!.requestText, "Spread my savings across my accounts");
    assert.equal(recent!.consentRecorded, true);
    assert.equal(view.challenges.items[0]!.reference, "55555555");
    assert.equal(view.challenges.items[0]!.details, "The balance shown is wrong");

    // The idempotency key, the consent record and the reviewer's note are not copied.
    assertNoSecret(response.body, [HIDDEN]);
  });
});

test("an empty queue is two empty lists", async () => {
  await withApp({}, async (app) => {
    const response = await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER });
    assert.deepEqual(response.json(), {
      approvals: { items: [], more: false },
      challenges: { items: [], more: false },
    });
  });
});

test("a decided approval and a closed challenge leave the queue (through the existing routes)", async () => {
  await withApp(SEEDED, async (app) => {
    const decided = await app.inject({
      method: "POST",
      url: `/v1/approvals/${A_OLD}/decision`,
      headers: REVIEWER,
      payload: { decision: "rejected" },
    });
    assert.equal(decided.statusCode, 200);
    const closed = await app.inject({
      method: "PATCH",
      url: `/v1/challenges/${C_OPEN}/status`,
      headers: REVIEWER,
      payload: { status: "closed" },
    });
    assert.equal(closed.statusCode, 200);

    const view = (
      await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER })
    ).json() as ReviewQueueView;
    assert.deepEqual(
      view.approvals.items.map((a) => a.approvalId),
      [A_NEW],
    );
    assert.deepEqual(
      view.challenges.items.map((c) => c.challengeId),
      [C_IN_REVIEW],
    );
  });
});

test("a store that cannot be read answers 503 with a fixed sentence", async () => {
  await withApp({ raw: "{not valid json" }, async (app) => {
    const response = await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER });
    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.json(), { error: "the review queue could not be read" });
  });
});

test("each list stops at QUEUE_LIMIT and says there are more", async () => {
  const now = new Date("2026-12-23T12:00:00.000Z");
  const many = Array.from({ length: QUEUE_LIMIT + 1 }, (_, i) => ({
    ...approval(`id-${String(i).padStart(4, "0")}`),
    createdAt: "2026-12-23T10:00:00.000Z",
    expiresAt: "2026-12-23T13:00:00.000Z",
  }));
  const challenges = Array.from({ length: QUEUE_LIMIT + 1 }, (_, i) => ({
    ...challenge(`c-${String(i).padStart(4, "0")}`),
    createdAt: "2026-12-23T10:00:00.000Z",
  }));
  let askedFor = 0;
  const view = await reviewQueueView({
    approvals: {
      listPending: async (_nowIso, limit) => {
        askedFor = limit;
        return many.slice(0, limit);
      },
    },
    challenges: { listAll: async () => challenges },
    now: () => now,
  });
  assert.equal(askedFor, QUEUE_LIMIT + 1, "one more than the limit, only to know there are more");
  assert.equal(view.approvals.items.length, QUEUE_LIMIT);
  assert.equal(view.approvals.more, true);
  assert.equal(view.challenges.items.length, QUEUE_LIMIT);
  assert.equal(view.challenges.more, true);
  // Same time: the id decides, so the order never changes between reads.
  assert.equal(view.approvals.items[0]!.approvalId, "id-0000");
});

test("with developer tools off the route is still served for the staff page: reviewer 200, customer 403, signed out 401", async () => {
  await withoutEnv(["EUNOMIA_DATABASE_URL"], () =>
    withTempDir("eunomia-dev-review-queue-off-", async (dir) => {
      const app = buildApp({
        logger: false,
        devTools: false,
        approvalStorePath: join(dir, "approvals.json"),
        challengeStorePath: join(dir, "challenges.json"),
        traceStorePath: join(dir, "traces.json"),
        policyAuditPath: join(dir, "policy-audit.jsonl"),
      });
      try {
        await app.ready();
        // the owner's decision, 24 December 2026: the queue moved to /admin, served in production.
        const reviewer = await app.inject({ method: "GET", url: URL_PATH, headers: REVIEWER });
        assert.equal(reviewer.statusCode, 200);
        const customer = await app.inject({ method: "GET", url: URL_PATH, headers: CUSTOMER });
        assert.equal(customer.statusCode, 403);
        assert.deepEqual(Object.keys(customer.json()), ["error"]);
        const signedOut = await app.inject({ method: "GET", url: URL_PATH });
        assert.equal(signedOut.statusCode, 401);
      } finally {
        await app.close();
      }
    }),
  );
});

test("a challenge's reference follows the same rule as the one the customer was given", () => {
  for (const id of [C_OPEN, "aa5a528b-7fcb-4c55-9a39-2f9d2c1b7e01"])
    assert.equal(challengeRef(id), challengeReference(id));
});
