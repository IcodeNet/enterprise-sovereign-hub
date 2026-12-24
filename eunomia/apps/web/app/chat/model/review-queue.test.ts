/**
 * The reviewer queue's words and decisions (E09, doc 23, section 3, item 5):
 * every id is shown with its meaning, a decision is sent to the right web
 * route with the right body, and a challenge offers only the moves its status
 * allows.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { ROUTES } from "./api";
import {
  actionWords,
  approvalRows,
  approvalsSummary,
  challengeRows,
  challengesSummary,
  confirmQuestion,
  decisionRequest,
  nextChallengeStatuses,
  QUEUE_LIMIT,
  reasonWords,
  reviewQueueErrorMessage,
  type QueuedApproval,
  type QueuedChallenge,
  type ReviewQueueView,
} from "./review-queue";

const APPROVAL: QueuedApproval = {
  approvalId: "11111111-1111-4111-8111-111111111111",
  reference: "11111111",
  customerId: "customer-001",
  actionType: "portfolio_spread",
  createdAt: "2026-12-23T10:00:00.000Z",
  expiresAt: "2026-12-23T11:00:00.000Z",
  requestText: "Spread my savings",
  consentRecorded: true,
};

const CHALLENGE: QueuedChallenge = {
  challengeId: "55555555-5555-4555-8555-555555555555",
  reference: "55555555",
  customerId: "customer-002",
  traceId: "0f6b1c2d-0000-4000-8000-000000000001",
  reason: "incorrect-data",
  requestedAction: "correct",
  status: "open",
  details: null,
  createdAt: "2026-12-23T09:00:00.000Z",
  updatedAt: "2026-12-23T09:00:00.000Z",
};

const view = (approvals: QueuedApproval[], challenges: QueuedChallenge[], more = false) =>
  ({
    approvals: { items: approvals, more },
    challenges: { items: challenges, more },
  }) satisfies ReviewQueueView;

test("every id is shown with what it means", () => {
  assert.match(actionWords("portfolio_spread"), /^portfolio_spread \(.+\)$/);
  assert.match(actionWords("run_projection_simulation"), /cannot run yet/);
  assert.equal(actionWords("new_thing"), "new_thing (not described here yet)");
  assert.match(reasonWords("policy-concern"), /^policy-concern \(.+\)$/);
  const approval = Object.fromEntries(approvalRows(APPROVAL).map((r) => [r.id, r.value]));
  assert.equal(approval.consent, "recorded: the customer ticked the consent card");
  assert.equal(approval.created, "10:00 on 23 Dec 2026 (UTC)");
  assert.match(approval.id!, /Reference 11111111/);
  const challenge = Object.fromEntries(challengeRows(CHALLENGE).map((r) => [r.id, r.value]));
  assert.equal(challenge.details, "none given");
  assert.match(challenge.status!, /^open \(nobody has picked it up yet\)$/);
  // /admin has no Observability pane, so the row says who can look the trace up instead.
  assert.doesNotMatch(challenge.trace!, /Observability pane/);
  assert.match(challenge.trace!, /give this trace id to whoever runs the server's traces/);
  for (const row of [...approvalRows(APPROVAL), ...challengeRows(CHALLENGE)])
    assert.ok(row.label.length > 0 && row.value.length > 0, row.id);
});

test("summaries say how many wait, and when the server's cap was reached", () => {
  assert.equal(approvalsSummary(view([], [])), "No approval waits for a decision.");
  assert.equal(challengesSummary(view([], [])), "No challenge is open.");
  assert.equal(
    approvalsSummary(view([APPROVAL], [])),
    "1 approval waits for a decision, oldest first.",
  );
  assert.match(
    challengesSummary(view([], [CHALLENGE, CHALLENGE], true)),
    new RegExp(`^2 challenges are not yet closed, oldest first \\(the oldest ${QUEUE_LIMIT} shown`),
  );
});

test("a challenge offers only the moves its status allows", () => {
  assert.deepEqual(nextChallengeStatuses("open"), ["in_review", "closed"]);
  assert.deepEqual(nextChallengeStatuses("in_review"), ["closed"]);
  assert.deepEqual(nextChallengeStatuses("closed"), []);
});

test("a decision goes to its web route with its method and body; ids are encoded", () => {
  assert.deepEqual(
    decisionRequest(
      {
        kind: "approval",
        id: APPROVAL.approvalId,
        reference: "11111111",
        customerId: "customer-001",
        decision: "rejected",
      },
      ROUTES,
    ),
    {
      url: `/api/approvals/${APPROVAL.approvalId}/decision`,
      method: "POST",
      body: '{"decision":"rejected"}',
    },
  );
  assert.deepEqual(
    decisionRequest(
      {
        kind: "challenge",
        id: "a/b",
        reference: "a",
        customerId: "customer-002",
        status: "closed",
      },
      ROUTES,
    ),
    {
      url: "/api/challenges/a%2Fb/status",
      method: "PATCH",
      body: '{"status":"closed"}',
    },
  );
});

test("approving warns that it runs at once; errors are in words", () => {
  assert.match(
    confirmQuestion({
      kind: "approval",
      id: "x",
      reference: "11111111",
      customerId: "customer-001",
      decision: "approved",
    }),
    /^Approve request reference 11111111 for customer customer-001\? It runs for the customer straight away/,
  );
  assert.match(
    confirmQuestion({
      kind: "challenge",
      id: "y",
      reference: "55555555",
      customerId: "customer-002",
      status: "closed",
    }),
    /Close challenge 55555555 .* not told, and any reviewer note already written is kept/,
  );
  assert.match(reviewQueueErrorMessage(403), /is for reviewers/);
  assert.match(reviewQueueErrorMessage(404), /not served by this server/);
});
