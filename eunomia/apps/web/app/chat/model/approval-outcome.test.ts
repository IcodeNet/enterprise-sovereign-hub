import assert from "node:assert/strict";
import test from "node:test";
import {
  approvalOutcomeMessage,
  approvalSettled,
  latestApprovalDecision,
} from "./approval-outcome";

test("an executed approval with a result is shown with its evidence card", () => {
  const message = approvalOutcomeMessage({
    approvalId: "a1",
    status: "executed",
    actionType: "portfolio_spread",
    result: {
      reply: "A reviewer has checked this.",
      title: "Savings spread (illustration)",
      rows: [],
    },
  });
  assert.equal(message?.content, "A reviewer has checked this.");
  assert.equal(message?.toolResult?.title, "Savings spread (illustration)");
});

test("a rejected, failed or expired approval says plainly that nothing was shown", () => {
  assert.match(
    approvalOutcomeMessage({ approvalId: "a", status: "rejected", actionType: "portfolio_spread" })
      ?.content ?? "",
    /did not approve/,
  );
  assert.match(
    approvalOutcomeMessage({ approvalId: "a", status: "failed", actionType: "portfolio_spread" })
      ?.content ?? "",
    /could not be completed safely/,
  );
  assert.match(
    approvalOutcomeMessage({ approvalId: "a", status: "expired", actionType: "portfolio_spread" })
      ?.content ?? "",
    /expired/,
  );
});

test("still pending, or not visible to this customer: nothing to add", () => {
  assert.equal(
    approvalOutcomeMessage({ approvalId: "a", status: "pending", actionType: "portfolio_spread" }),
    null,
  );
  assert.equal(approvalOutcomeMessage(null), null);
});

/** A live-stream event for customer-001. */
function event(type: string, timestamp: string, message = "m") {
  return { type, customerId: "customer-001", timestamp, message };
}

test("the latest reviewer decision on the live stream is the nudge to re-check", () => {
  assert.equal(latestApprovalDecision([]), null);
  assert.equal(latestApprovalDecision([event("assistant_reply", "2026-11-04T20:00:02Z")]), null);
  // Events arrive newest first; the first decision is the latest one.
  assert.equal(
    latestApprovalDecision([
      event("assistant_reply", "2026-11-04T20:00:03Z"),
      event(
        "approval_decided",
        "2026-11-04T20:00:02Z",
        "Reviewer approved portfolio_spread (executed)",
      ),
      event(
        "approval_decided",
        "2026-11-04T20:00:01Z",
        "Reviewer rejected portfolio_spread (rejected)",
      ),
    ]),
    "2026-11-04T20:00:02Z Reviewer approved portfolio_spread (executed)",
  );
});

test("approved but not yet run is still in progress: the watch waits for executed or failed", () => {
  assert.equal(approvalSettled("pending"), false);
  assert.equal(approvalSettled("approved"), false);
  // Claimed by a server and running: still in progress.
  assert.equal(approvalSettled("executing"), false);
  assert.equal(approvalSettled(undefined), false);
  for (const status of ["executed", "failed", "rejected", "expired"] as const) {
    assert.equal(approvalSettled(status), true, status);
  }
});
