/**
 * The reviewer queue's decision flow (model/review-decision.ts), with a fake
 * `fetch`: what is sent, and the message for every outcome the server can
 * give (review of PR #213, points B2, B3 and B5). Also the panel's steps:
 * nothing is sent before the reviewer confirms, and a changed token drops a
 * half-made decision and a late answer.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  DECISION_TIMEOUT_MS,
  decisionReducer,
  initialDecisionState,
  SESSION_CHANGED_MESSAGE,
  SESSION_UNCHECKED_MESSAGE,
  sendReviewDecision,
  stopBeforeSend,
} from "./review-decision";
import type { Decision } from "./review-queue";

const APPROVE: Decision = {
  kind: "approval",
  id: "11111111-1111-4111-8111-111111111111",
  reference: "11111111",
  customerId: "customer-001",
  decision: "approved",
};
const REJECT: Decision = { ...APPROVE, decision: "rejected" };
const CLOSE: Decision = {
  kind: "challenge",
  id: "55555555-5555-4555-8555-555555555555",
  reference: "55555555",
  customerId: "customer-002",
  status: "closed",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake `fetch` that records the call and answers with `answer` (or throws it). */
function answering(answer: Response | Error) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (answer instanceof Error) throw answer;
    return answer;
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

/** Words no message may use when the result is not known. */
const SAYS_UNCHANGED = /nothing was changed|not changed|Sent\b/i;

test("a decision is sent to its web route with the token, and 'ran' is said only when it ran", async () => {
  const { fetch, calls } = answering(json({ status: "executed", outcome: "executed" }));
  const message = await sendReviewDecision(APPROVE, "reviewer-a", { fetch });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, `/api/approvals/${APPROVE.id}/decision`);
  assert.equal(calls[0]!.init.method, "POST");
  assert.equal(calls[0]!.init.body, '{"decision":"approved"}');
  assert.equal(
    (calls[0]!.init.headers as Record<string, string>).Authorization,
    "Bearer reviewer-a",
  );
  assert.match(message, /reference 11111111 was approved and has run for the customer/);
});

test("rejected: said as rejected, and that the customer is told", async () => {
  const { fetch } = answering(json({ status: "rejected", outcome: "rejected" }));
  assert.match(
    await sendReviewDecision(REJECT, "reviewer-a", { fetch }),
    /was rejected\. It will not run/,
  );
});

test("already decided by someone else: the reviewer is told theirs did not apply, and how it stands", async () => {
  const { fetch } = answering(json({ status: "executed", outcome: "already_decided" }));
  const message = await sendReviewDecision(REJECT, "reviewer-b", { fetch });
  assert.match(message, /Your decision did not apply/);
  assert.match(message, /already been decided/);
  assert.match(message, /executed \(approved, and it ran for the customer\)/);
  assert.doesNotMatch(message, /was rejected/);
});

test("expired: neither approved nor rejected", async () => {
  const { fetch } = answering(json({ status: "expired", outcome: "expired" }));
  const message = await sendReviewDecision(APPROVE, "reviewer-a", { fetch });
  assert.match(message, /had expired .* neither approved nor rejected/);
  assert.doesNotMatch(message, /has run/);
});

test("approved but failed to run: said plainly that nothing was done", async () => {
  const { fetch } = answering(json({ status: "failed", outcome: "failed" }));
  const message = await sendReviewDecision(APPROVE, "reviewer-a", { fetch });
  assert.match(message, /approved, but it could not run, so nothing was done for the customer/);
  assert.doesNotMatch(message, /has run/);
});

test("approved and still running: not told it ran, and how to read a run that stays executing", async () => {
  const { fetch } = answering(json({ status: "executing", outcome: "approved" }));
  const message = await sendReviewDecision(APPROVE, "reviewer-a", { fetch });
  assert.match(message, /was approved; it has not finished running yet/);
  assert.match(message, /executing \(approved, and a server is running it now/);
  assert.match(message, /it is not run again by itself/);
  assert.doesNotMatch(message, /has run/);
});

test("a 200 without an outcome is not read as success", async () => {
  const { fetch } = answering(json({ status: "executed" }));
  assert.match(
    await sendReviewDecision(REJECT, "reviewer-a", { fetch }),
    /did not say whether your decision applied/,
  );
});

test("the page waits 15 seconds by default, longer than the web server's 10", () => {
  assert.equal(DECISION_TIMEOUT_MS, 15_000);
});

test("timeout: the result is unknown and the message says how to check; never 'nothing was changed'", async () => {
  // A fetch that never answers until the page aborts it.
  const fetch = ((_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    })) as unknown as typeof globalThis.fetch;
  const message = await sendReviewDecision(APPROVE, "reviewer-a", { fetch, timeoutMs: 5 });
  assert.match(message, /No answer came within 0\.005 seconds/);
  assert.match(
    message,
    /cannot tell whether request reference 11111111 was decided: it may have been/,
  );
  // Review of PR #225: absence from the list is "decided or expired", never "decided" alone.
  assert.match(
    message,
    /if request reference 11111111 is no longer in it, it may have been decided/,
  );
  assert.match(message, /or it may have expired/);
  // Optional point O1 of the second review: "still there" is not "not decided" for sure.
  assert.match(message, /the server may still be working on it, so read the list again/);
  assert.doesNotMatch(message, SAYS_UNCHANGED);
});

test("the web server's own time-out (502, API unavailable) and a 500 are unknown results too", async () => {
  const gaveUp = answering(json({ error: "x", upstreamUnavailable: true }, 502));
  const first = await sendReviewDecision(APPROVE, "reviewer-a", { fetch: gaveUp.fetch });
  assert.match(first, /stopped waiting for the API .* it may have been/);
  assert.doesNotMatch(first, SAYS_UNCHANGED);
  const broken = answering(json({ error: "x" }, 500));
  const second = await sendReviewDecision(CLOSE, "reviewer-a", { fetch: broken.fetch });
  assert.match(second, /cannot tell whether challenge 55555555 changed/);
  assert.doesNotMatch(second, SAYS_UNCHANGED);
});

test("network error: the result is unknown, never 'nothing was changed'", async () => {
  const { fetch } = answering(new TypeError("Failed to fetch"));
  const message = await sendReviewDecision(APPROVE, "reviewer-a", { fetch });
  assert.match(message, /could not be reached .* it may have been/);
  assert.doesNotMatch(message, SAYS_UNCHANGED);
});

test("refusals before anything changed (every answer below 500 that is not a success) do say nothing was changed", async () => {
  for (const status of [400, 401, 403, 404, 413]) {
    const { fetch } = answering(json({ error: "x" }, status));
    assert.match(await sendReviewDecision(APPROVE, "reviewer-a", { fetch }), /nothing was changed/);
  }
});

test("a challenge answer of 200 that cannot be read is an unknown result, never 'undefined'", async () => {
  // Optional point O2 of the second review.
  const notJson = answering(new Response("not json", { status: 200 }));
  const message = await sendReviewDecision(CLOSE, "reviewer-a", { fetch: notJson.fetch });
  assert.match(
    message,
    /its answer could not be read, so we cannot tell whether challenge 55555555 changed/,
  );
  assert.doesNotMatch(message, /undefined/);
  assert.doesNotMatch(message, SAYS_UNCHANGED);
});

test("a challenge closed from the page: PATCH with the status only; the note is said to be kept", async () => {
  const { fetch, calls } = answering(json({ status: "closed" }));
  const message = await sendReviewDecision(CLOSE, "reviewer-a", { fetch });
  assert.equal(calls[0]!.init.method, "PATCH");
  assert.equal(calls[0]!.init.body, '{"status":"closed"}');
  assert.match(message, /is closed\. Any reviewer note already written was kept/);
});

test("the panel's steps: ask first, send only after confirming, then the message", () => {
  let state = initialDecisionState("reviewer-a");
  // Sending with nothing asked does nothing.
  assert.equal(decisionReducer(state, { type: "send" }).sending, false);
  state = decisionReducer(state, { type: "ask", decision: APPROVE });
  assert.equal(state.asking, APPROVE, "the confirmation question is shown");
  assert.equal(state.sending, false, "a click only asks");
  assert.equal(decisionReducer(state, { type: "cancel" }).asking, null);
  state = decisionReducer(state, { type: "send" });
  assert.equal(state.sending, true);
  state = decisionReducer(state, { type: "answered", viewer: "reviewer-a", notice: "done" });
  assert.deepEqual(state, { viewer: "reviewer-a", asking: null, sending: false, notice: "done" });
});

test("a changed viewer drops the half-made decision, and a late answer is not shown to the next person", () => {
  let state = decisionReducer(initialDecisionState("reviewer-a"), {
    type: "ask",
    decision: APPROVE,
  });
  state = decisionReducer(state, { type: "send" });
  state = decisionReducer(state, { type: "viewer", viewer: "customer-b" });
  assert.deepEqual(state, initialDecisionState("customer-b"));
  // reviewer-a's answer arrives now: customer-b never sees it.
  state = decisionReducer(state, { type: "answered", viewer: "reviewer-a", notice: "for a" });
  assert.equal(state.notice, null);
  // The same viewer again keeps what is there.
  const asked = decisionReducer(state, { type: "ask", decision: CLOSE });
  assert.equal(decisionReducer(asked, { type: "viewer", viewer: "customer-b" }), asked);
});

test("timeout, and the request expires before the list is read: no decision is claimed from its absence", async () => {
  // The decision never reached the API, and the request's deadline then passed,
  // so it leaves the list undecided. The message must allow for that.
  const fetch = ((_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    })) as unknown as typeof globalThis.fetch;
  const message = await sendReviewDecision(REJECT, "reviewer-a", { fetch, timeoutMs: 5 });
  assert.match(
    message,
    /it may have expired \(a request leaves the list once its deadline passes, without being decided\)/,
  );
  assert.doesNotMatch(message, /no longer in it, it was decided/);
  assert.doesNotMatch(message, SAYS_UNCHANGED);
  // The same allowance when the connection fails.
  const lost = answering(new TypeError("Failed to fetch"));
  assert.match(
    await sendReviewDecision(REJECT, "reviewer-a", { fetch: lost.fetch }),
    /may have expired/,
  );
});

test("a staged decision belongs to the person who opened it: another sign-in before Confirm drops it", () => {
  // Reviewer A opens a decision; reviewer B signs in in another tab; A's page presses Confirm.
  let state = decisionReducer(initialDecisionState("signed-in:reviewer-a"), {
    type: "ask",
    decision: APPROVE,
  });
  state = decisionReducer(state, { type: "send" });
  const stop = stopBeforeSend(state.viewer, { kind: "viewer", viewer: "signed-in:reviewer-b" });
  assert.deepEqual(stop, {
    type: "session-changed",
    viewer: "signed-in:reviewer-b",
    notice: SESSION_CHANGED_MESSAGE,
  });
  state = decisionReducer(state, stop!);
  assert.equal(state.asking, null, "the decision is dropped, not sent");
  assert.equal(state.sending, false);
  assert.equal(state.viewer, "signed-in:reviewer-b");
  assert.match(state.notice ?? "", /not sent and nothing was changed/);
  // The page then follows the new session: the same viewer keeps the message.
  assert.equal(decisionReducer(state, { type: "viewer", viewer: "signed-in:reviewer-b" }), state);
  // Reviewer A's own late answer, if any, is never shown to B.
  assert.equal(
    decisionReducer(state, { type: "answered", viewer: "signed-in:reviewer-a", notice: "for a" }),
    state,
  );
});

test("signed out before Confirm: the decision is dropped too", () => {
  const stop = stopBeforeSend("signed-in:reviewer-a", { kind: "viewer", viewer: null });
  assert.equal(stop?.type, "session-changed");
});

test("the same person at Confirm: the decision goes ahead", () => {
  assert.equal(
    stopBeforeSend("signed-in:reviewer-a", { kind: "viewer", viewer: "signed-in:reviewer-a" }),
    null,
  );
});

test("the session could not be read at Confirm: nothing is sent, and the question stays open", () => {
  let state = decisionReducer(initialDecisionState("signed-in:reviewer-a"), {
    type: "ask",
    decision: APPROVE,
  });
  state = decisionReducer(state, { type: "send" });
  const stop = stopBeforeSend(state.viewer, { kind: "failed" });
  assert.deepEqual(stop, { type: "not-sent", notice: SESSION_UNCHECKED_MESSAGE });
  state = decisionReducer(state, stop!);
  assert.equal(state.asking, APPROVE);
  assert.equal(state.sending, false);
  assert.match(state.notice ?? "", /Nothing was sent/);
});
