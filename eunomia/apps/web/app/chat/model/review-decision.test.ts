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
  OPENED_BY_CHANGED_ERROR,
  OPENED_BY_HEADER as SERVER_OPENED_BY_HEADER,
  OPENED_BY_TOKEN_CHANGED_ERROR,
  tokenOpenedBy,
} from "../../api/_lib/upstream-auth";
import {
  checkViewerWithin,
  DECISION_TIMEOUT_MS,
  decisionReducer,
  type DecisionEvent,
  type DecisionState,
  OPENED_BY_HEADER,
  OPENED_BY_UNHASHABLE_MESSAGE,
  openedByHeaderValue,
  runDecisionSend,
  SESSION_CHECK_TIMEOUT_MS,
  type ViewerCheck,
  VIEWER_CHANGED_AT_SEND_MESSAGE,
  initialDecisionState,
  SESSION_CHANGED_MESSAGE,
  SESSION_UNCHECKED_MESSAGE,
  sendReviewDecision,
  stopBeforeSend,
  TOKEN_CHANGED_AT_SEND_MESSAGE,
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

// Issues #227 and #231: the request names who opened the decision, the session
// check has a time limit, and the panel's send step is driven as the panel wires it.

test("the request names who opened the decision, in the header the web server reads", async () => {
  assert.equal(OPENED_BY_HEADER, SERVER_OPENED_BY_HEADER);
  const { fetch, calls } = answering(json({ status: "rejected", outcome: "rejected" }));
  await sendReviewDecision(REJECT, "session", { fetch, openedBy: "signed-in:person é/1" });
  const headers = calls[0]!.init.headers as Record<string, string>;
  assert.equal(decodeURIComponent(headers[OPENED_BY_HEADER]!), "signed-in:person é/1");
  // Without a viewer, no such header is sent.
  const plain = answering(json({ status: "rejected", outcome: "rejected" }));
  await sendReviewDecision(REJECT, "session", { fetch: plain.fetch });
  assert.equal(OPENED_BY_HEADER in (plain.calls[0]!.init.headers as Record<string, string>), false);
});

test("a 409 from the web server's own check says another person signed in and nothing was sent", async () => {
  const { fetch } = answering(json({ error: "x", viewerChanged: true }, 409));
  assert.equal(
    await sendReviewDecision(APPROVE, "session", { fetch, openedBy: "signed-in:a" }),
    VIEWER_CHANGED_AT_SEND_MESSAGE,
  );
  assert.equal(
    VIEWER_CHANGED_AT_SEND_MESSAGE,
    "Another person signed in before this was sent, so nothing was sent. If you are a reviewer, choose again from the list; if not, there is nothing here for you to decide.",
  );
  // Any other 409 is an ordinary refusal.
  const other = answering(json({ error: "conflict" }, 409));
  assert.match(
    await sendReviewDecision(APPROVE, "session", { fetch: other.fetch }),
    /HTTP 409\) before changing anything/,
  );
});

test("the session-check message puts the button label in quotation marks", () => {
  assert.match(SESSION_UNCHECKED_MESSAGE, /Choose "Yes, send it" to try again/);
});

/** Session checks for the tests below: one that never answers, one that throws, one that answers. */
const never = () => new Promise<ViewerCheck>(() => undefined);
const thrown = () => Promise.reject(new Error("boom"));
const quick = async (): Promise<ViewerCheck> => ({ kind: "viewer", viewer: "signed-in:a" });

test("a session check that stalls is treated as failed after the time limit", async () => {
  assert.equal(SESSION_CHECK_TIMEOUT_MS, 5_000);
  const started = Date.now();
  assert.deepEqual(await checkViewerWithin(never, 20), { kind: "failed" });
  assert.ok(Date.now() - started < 2_000);
  assert.deepEqual(await checkViewerWithin(thrown, 1_000), { kind: "failed" });
  assert.deepEqual(await checkViewerWithin(quick, 1_000), {
    kind: "viewer",
    viewer: "signed-in:a",
  });
});

test("a session check that runs out of time is cancelled, so its late answer cannot change the page (issue #240)", async () => {
  let seen: AbortSignal | undefined;
  const stalls = (signal?: AbortSignal) => {
    seen = signal;
    return new Promise<ViewerCheck>(() => undefined);
  };
  assert.deepEqual(await checkViewerWithin(stalls, 20), { kind: "failed" });
  assert.equal(seen?.aborted, true);
  // A check that answers in time is not cancelled.
  let quickSignal: AbortSignal | undefined;
  await checkViewerWithin(async (signal) => {
    quickSignal = signal;
    return { kind: "viewer", viewer: "signed-in:a" };
  }, 1_000);
  assert.equal(quickSignal?.aborted, false);
});

/**
 * Drives the panel's send step as components/ReviewQueuePanel.tsx wires it:
 * the real reducer, a session check and a fake `fetch`. The repo's component
 * tests render to HTML only (no browser to click in), so the step itself is
 * the smallest unit that holds the wiring.
 */
async function drive(options: {
  check?: (signal?: AbortSignal) => Promise<ViewerCheck>;
  answer: Response | Error;
  timeoutMs?: number;
  viewer?: string;
  onPageNotice?: (message: string) => void;
}) {
  let state: DecisionState = decisionReducer(
    initialDecisionState(options.viewer ?? "signed-in:a"),
    {
      type: "ask",
      decision: APPROVE,
    },
  );
  const dispatch = (event: DecisionEvent) => {
    state = decisionReducer(state, event);
  };
  let rereads = 0;
  const { fetch, calls } = answering(options.answer);
  await runDecisionSend({
    asking: state.asking!,
    openedBy: state.viewer,
    token: "signed-in-session",
    checkViewer: options.check,
    dispatch,
    reread: () => (rereads += 1),
    fetch,
    sessionCheckTimeoutMs: options.timeoutMs,
    onPageNotice: options.onPageNotice,
  });
  return { state, rereads, calls };
}

test("send step: same person, so the decision is sent with who opened it, answered and the list read again", async () => {
  const { state, rereads, calls } = await drive({
    check: async () => ({ kind: "viewer", viewer: "signed-in:a" }),
    answer: json({ status: "executed", outcome: "executed" }),
  });
  assert.equal(calls.length, 1);
  assert.equal(
    (calls[0]!.init.headers as Record<string, string>)[OPENED_BY_HEADER],
    encodeURIComponent("signed-in:a"),
  );
  assert.equal(state.asking, null);
  assert.equal(state.sending, false);
  assert.match(state.notice ?? "", /has run for the customer/);
  assert.equal(rereads, 1);
});

test("send step: another person signed in before the check, so nothing is sent", async () => {
  const { state, rereads, calls } = await drive({
    check: async () => ({ kind: "viewer", viewer: "signed-in:b" }),
    answer: json({}),
  });
  assert.equal(calls.length, 0);
  assert.equal(state.viewer, "signed-in:b");
  assert.equal(state.notice, SESSION_CHANGED_MESSAGE);
  assert.equal(rereads, 1);
});

test("send step: the session check stalls, so nothing is sent and the question stays open", async () => {
  const { state, calls } = await drive({
    check: never,
    answer: json({}),
    timeoutMs: 20,
  });
  assert.equal(calls.length, 0);
  assert.equal(state.sending, false, "the buttons work again");
  assert.deepEqual(state.asking, APPROVE, "the reviewer can confirm or cancel again");
  assert.equal(state.notice, SESSION_UNCHECKED_MESSAGE);
});

test("send step: the web server refuses with 409, so the page says so, reads the list again and checks the session again at once", async () => {
  let checks = 0;
  const { state, rereads, calls } = await drive({
    check: async () => {
      checks += 1;
      return { kind: "viewer", viewer: "signed-in:a" };
    },
    answer: json({ error: "x", viewerChanged: true }, 409),
  });
  assert.equal(calls.length, 1);
  assert.equal(state.notice, VIEWER_CHANGED_AT_SEND_MESSAGE);
  assert.equal(state.asking, null, "the reviewer chooses again");
  assert.equal(rereads, 1);
  // Once before sending and once after the 409, so the page follows the new person (issue #236).
  assert.equal(checks, 2);
});

// Issue #236: the page follows the new person after a 409, the message is shown
// outside the panel, sign-in off sends a hash of the token, and the 409 sentence fits the mode.

test("send step: after a 409 the message goes outside the panel, not inside it", async () => {
  const shown: string[] = [];
  const { state } = await drive({
    check: async () => ({ kind: "viewer", viewer: "signed-in:a" }),
    answer: json({ error: "x", viewerChanged: true }, 409),
    onPageNotice: (message) => shown.push(message),
  });
  assert.deepEqual(shown, [VIEWER_CHANGED_AT_SEND_MESSAGE]);
  assert.equal(state.notice, null, "not shown twice");
  assert.equal(state.sending, false);
});

test("send step: stopped because the session changed, the message goes outside the panel (issue #240)", async () => {
  const shown: string[] = [];
  const { state, calls, rereads } = await drive({
    check: async () => ({ kind: "viewer", viewer: "signed-in:b" }),
    answer: json({}),
    onPageNotice: (message) => shown.push(message),
  });
  assert.equal(calls.length, 0, "nothing is sent");
  assert.deepEqual(shown, [SESSION_CHANGED_MESSAGE]);
  assert.equal(state.notice, null, "not shown twice");
  assert.equal(state.viewer, "signed-in:b");
  assert.equal(state.asking, null);
  assert.equal(rereads, 1);
});

test("send step: any other answer stays in the panel and does not check the session again", async () => {
  const shown: string[] = [];
  let checks = 0;
  const { state } = await drive({
    check: async () => {
      checks += 1;
      return { kind: "viewer", viewer: "signed-in:a" };
    },
    answer: json({ status: "executed", outcome: "executed" }),
    onPageNotice: (message) => shown.push(message),
  });
  assert.deepEqual(shown, []);
  assert.match(state.notice ?? "", /has run for the customer/);
  assert.equal(checks, 1);
});

test("sign-in off: the header carries the token's SHA-256 hash, the same value the web server makes, never the token", async () => {
  const value = await openedByHeaderValue("token:demo-reviewer-001");
  assert.equal(value, tokenOpenedBy("demo-reviewer-001"));
  assert.match(value, /^token-sha256:[0-9a-f]{64}$/);
  // Non-ASCII tokens hash the same on both sides (UTF-8).
  assert.equal(await openedByHeaderValue("token:é/1"), tokenOpenedBy("é/1"));
  // The signed-in form is unchanged.
  assert.equal(await openedByHeaderValue("signed-in:person-1"), "signed-in:person-1");

  const { calls } = await drive({
    viewer: "token:demo-reviewer-001",
    answer: json({ status: "executed", outcome: "executed" }),
  });
  const headers = calls[0]!.init.headers as Record<string, string>;
  assert.equal(decodeURIComponent(headers[OPENED_BY_HEADER]!), tokenOpenedBy("demo-reviewer-001"));
  assert.equal(headers[OPENED_BY_HEADER]!.includes("demo-reviewer-001"), false);
});

test("sign-in off: without Web Crypto nothing is sent, and the message says so plainly", async () => {
  const crypto = Object.getOwnPropertyDescriptor(globalThis, "crypto")!;
  Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
  try {
    const { fetch, calls } = answering(json({}));
    assert.equal(
      await sendReviewDecision(APPROVE, "demo-reviewer-001", {
        fetch,
        openedBy: "token:demo-reviewer-001",
      }),
      OPENED_BY_UNHASHABLE_MESSAGE,
    );
    assert.equal(calls.length, 0);
  } finally {
    Object.defineProperty(globalThis, "crypto", crypto);
  }
});

test("a 409 with sign-in off says the token changed; with sign-in on it keeps its sentence", async () => {
  const off = answering(json({ error: "x", viewerChanged: true }, 409));
  assert.equal(
    await sendReviewDecision(APPROVE, "demo-reviewer-001", {
      fetch: off.fetch,
      openedBy: "token:demo-reviewer-001",
    }),
    TOKEN_CHANGED_AT_SEND_MESSAGE,
  );
  assert.equal(
    TOKEN_CHANGED_AT_SEND_MESSAGE,
    "The token changed before this was sent, so nothing was sent. If the new token is a reviewer's, choose again from the list; if not, there is nothing here for you to decide.",
  );
  // The page's sentences match the web server's own, in each mode.
  assert.equal(TOKEN_CHANGED_AT_SEND_MESSAGE, OPENED_BY_TOKEN_CHANGED_ERROR);
  assert.equal(VIEWER_CHANGED_AT_SEND_MESSAGE, OPENED_BY_CHANGED_ERROR);
  const on = answering(json({ error: "x", viewerChanged: true }, 409));
  assert.equal(
    await sendReviewDecision(APPROVE, "session", { fetch: on.fetch, openedBy: "signed-in:a" }),
    VIEWER_CHANGED_AT_SEND_MESSAGE,
  );
});
