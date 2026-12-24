/**
 * Sending a reviewer's decision from the reviewer queue (E09, doc 23, section
 * 3, item 5) and saying in plain words what happened. Plain functions, so the
 * whole flow is tested with a fake `fetch` and no React
 * (review-decision.test.ts); components/ReviewQueuePanel.tsx only wires them up.
 *
 * Fixes from the security review of PR #213:
 * - B2: a 200 answer is not "done". The approval route answers 200 even when
 *   the decision did not apply (someone had already decided, the request had
 *   expired, or it was approved but could not run), so the message is built
 *   from the answer's `outcome` and `status`.
 * - B3: when no answer comes (a time-out, a lost connection or a server
 *   error), the decision may still have been applied, so the message says the
 *   result is unknown and how to check it, never "nothing was changed".
 * - B5: what the panel keeps between clicks (the question being asked, the
 *   send in progress, the message) is a reducer, so a half-made decision and a
 *   late answer are dropped when the signed-in person changes.
 *
 * From the review of PR #225: a staged decision is tied to the person who
 * opened it (`viewer`, the signed-in person's id, not the fixed word sent in
 * place of a session token), and the session is read again just before
 * sending (`stopBeforeSend`), so a decision opened by one reviewer is never
 * sent with another's session.
 *
 * Follow-ups from issues #227 and #231: the request itself names who opened
 * the decision (OPENED_BY_HEADER), and the web server refuses it with 409
 * when someone else is signed in by then (apps/web/app/api/_lib/upstream-auth.ts,
 * `openedByRefusal`); the session check before sending has a time limit
 * (`checkViewerWithin`); and the send step itself is a plain function
 * (`runDecisionSend`), so its wiring is tested without a browser.
 *
 * Follow-ups from issue #236: with sign-in off the header carries a SHA-256
 * hash of the token, never the token (`openedByHeaderValue`); the 409 sentence
 * fits the mode (nobody signs in when sign-in is off); and after a 409 the
 * page reads the session again at once, so it follows the new person
 * straight away (`runDecisionSend`, `onPageNotice`).
 */
import { authHeaders, ROUTES } from "./api";
import { type Decision, decisionRequest } from "./review-queue";

/**
 * How long the page waits for a decision's answer: 15 seconds. The web
 * server's own pass-through gives up on the API after 10 seconds by default
 * (apps/web/app/api/_lib/forward.ts) and answers 502, so this only fires when
 * that answer itself does not arrive.
 */
export const DECISION_TIMEOUT_MS = 15_000;

/**
 * How long the page waits for the session check before sending: 5 seconds,
 * reading the answer's body included. After that the decision is treated as
 * not sent, and the reviewer can confirm or cancel again.
 */
export const SESSION_CHECK_TIMEOUT_MS = 5_000;

/**
 * The header that names who opened the decision. The same name as
 * OPENED_BY_HEADER in apps/web/app/api/_lib/upstream-auth.ts (a test checks
 * that they match); the web server reads it and never passes it to the API.
 */
export const OPENED_BY_HEADER = "x-eunomia-opened-by";

/** Said when the web server found someone else signed in when the decision arrived (HTTP 409, sign-in on). */
export const VIEWER_CHANGED_AT_SEND_MESSAGE =
  "Another person signed in before this was sent, so nothing was sent. If you are a reviewer, choose again from the list; if not, there is nothing here for you to decide.";

/** Said for the same 409 with sign-in off, where nobody signs in: the token sent was not the one the decision was opened with. */
export const TOKEN_CHANGED_AT_SEND_MESSAGE =
  "The token changed before this was sent, so nothing was sent. If the new token is a reviewer's, choose again from the list; if not, there is nothing here for you to decide.";

/** Said when the browser could not hash the token (Web Crypto is missing, for example on a plain-http page that is not localhost). */
export const OPENED_BY_UNHASHABLE_MESSAGE =
  "Nothing was sent, and nothing was changed. This browser can only prepare the request on a secure page: open the staff page with an https address (or on localhost) and try again.";

/** The start of the page's viewer with sign-in off (apps/web/app/admin/model/admin-access.ts, `viewerOf`). */
const TOKEN_VIEWER_PREFIX = "token:";

/**
 * What goes in OPENED_BY_HEADER for a viewer. Signed in (`signed-in:<subject>`):
 * the viewer as it is. Sign-in off (`token:<token>`): `token-sha256:` and the
 * SHA-256 hash of the token in lower-case hex, made with Web Crypto, so the
 * token itself is never repeated in a second header; the web server makes the
 * same value with node:crypto (apps/web/app/api/_lib/upstream-auth.ts,
 * `tokenOpenedBy`) and compares the two. Throws when Web Crypto is missing.
 */
export async function openedByHeaderValue(openedBy: string): Promise<string> {
  if (!openedBy.startsWith(TOKEN_VIEWER_PREFIX)) return openedBy;
  const token = openedBy.slice(TOKEN_VIEWER_PREFIX.length);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0"));
  return `token-sha256:${hex.join("")}`;
}

/** How an approval stands, in words (the API's `status` value first, so it can be looked up). */
const APPROVAL_STANDING: Record<string, string> = {
  executed: "executed (approved, and it ran for the customer)",
  failed: "failed (approved, but it could not run, so nothing was done for the customer)",
  rejected: "rejected (it will not run)",
  approved: "approved (it has not run yet)",
  executing:
    "executing (approved, and a server is running it now; if it still reads executing after a few minutes, the server may have stopped while running it: it is not run again by itself, and whoever runs the server must check whether it ran)",
  expired: "expired (too late to approve or reject)",
  pending: "pending (still waiting for a decision)",
};

function approvalStanding(status: unknown): string {
  return typeof status === "string"
    ? (APPROVAL_STANDING[status] ?? `${status} (not described here yet)`)
    : "unknown (the answer did not say)";
}

/**
 * What to do when the result is not known: the list is read again after
 * every decision. An approval can leave the list without being decided: the
 * list leaves out a request once its deadline has passed. So absence from the
 * list says "decided or expired", never "decided" alone.
 */
function howToCheck(decision: Decision): string {
  return decision.kind === "approval"
    ? `The list was read again: if request reference ${decision.reference} is no longer in it, it may have been decided (and may have run for the customer), or it may have expired (a request leaves the list once its deadline passes, without being decided). If it is still there, it had not been decided when the list was read, but the server may still be working on it, so read the list again in a moment before deciding it again.`
    : `The list was read again: look at challenge ${decision.reference}'s status there to see whether it changed.`;
}

function unknownResult(decision: Decision, why: string): string {
  const what =
    decision.kind === "approval"
      ? `request reference ${decision.reference} was decided`
      : `challenge ${decision.reference} changed`;
  return `${why}, so we cannot tell whether ${what}: it may have been. ${howToCheck(decision)}`;
}

/** What happened, as the page can tell it. */
export type DecisionAnswer =
  | { kind: "answered"; status: number; body: unknown }
  | { kind: "timeout"; afterMs: number }
  | { kind: "network" };

/**
 * The message for a decision's answer. `openedBy` (the panel's viewer) only
 * picks the 409 sentence: a `token:` viewer means sign-in is off. Exported
 * for the tests.
 */
export function decisionMessage(
  decision: Decision,
  answer: DecisionAnswer,
  openedBy?: string,
): string {
  if (answer.kind === "timeout")
    return unknownResult(
      decision,
      `No answer came within ${answer.afterMs / 1000} seconds (the page stopped waiting)`,
    );
  if (answer.kind === "network")
    return unknownResult(decision, "The server could not be reached (the connection failed)");

  const { status, body } = answer;
  const fields = (body ?? {}) as {
    outcome?: unknown;
    status?: unknown;
    upstreamUnavailable?: unknown;
  };
  if (status >= 500) {
    // 502 with upstreamUnavailable: the web server stopped waiting for the API, which may carry on.
    return fields.upstreamUnavailable === true
      ? unknownResult(
          decision,
          `The web server stopped waiting for the API (HTTP ${status}, no answer in time)`,
        )
      : unknownResult(decision, `The server reported an error (HTTP ${status})`);
  }
  // The web server's own check (upstream-auth.ts): the API was not called.
  if (isViewerChanged(answer))
    return openedBy?.startsWith(TOKEN_VIEWER_PREFIX)
      ? TOKEN_CHANGED_AT_SEND_MESSAGE
      : VIEWER_CHANGED_AT_SEND_MESSAGE;
  if (status === 403)
    return `Only a reviewer may decide this (HTTP 403, refused), so nothing was changed.`;
  if (status === 404)
    return `This ${decision.kind} was not found (HTTP 404), so nothing was changed. The list was read again.`;
  if (status < 200 || status >= 300)
    return `The server refused this (HTTP ${status}) before changing anything, so nothing was changed. The list was read again.`;

  if (decision.kind === "challenge") {
    if (typeof fields.status !== "string")
      return unknownResult(
        decision,
        `The server answered (HTTP ${status}), but its answer could not be read`,
      );
    if (fields.status !== decision.status)
      return `The server answered, but challenge ${decision.reference} now reads "${String(fields.status)}", not what you chose. The list was read again.`;
    return decision.status === "closed"
      ? `Challenge ${decision.reference} is closed. Any reviewer note already written was kept. The customer is not told.`
      : `Challenge ${decision.reference} is marked as in review.`;
  }

  const ref = `Request reference ${decision.reference}`;
  switch (fields.outcome) {
    case "executed":
      return `${ref} was approved and has run for the customer.`;
    case "failed":
      return `${ref} was approved, but it could not run, so nothing was done for the customer. The customer is told it could not be completed and to ask again.`;
    case "rejected":
      return `${ref} was rejected. It will not run, and the customer is told it was not approved.`;
    case "approved":
      return `${ref} was approved; it has not finished running yet. It stands as ${approvalStanding(fields.status)}. The list was read again.`;
    case "expired":
      return `${ref} had expired before your decision reached the server, so it was neither approved nor rejected. The customer is told it expired and can ask again.`;
    case "already_decided":
      return `Your decision did not apply: ${ref} had already been decided before it arrived (by another reviewer, by you from an older list, or by you in another tab or click at the same time). It stands as ${approvalStanding(fields.status)}.`;
    default:
      return `The server answered, but did not say whether your decision applied. ${ref} stands as ${approvalStanding(fields.status)}. The list was read again.`;
  }
}

/** The web server's own 409 (upstream-auth.ts): the person or token changed, and the API was not called. */
function isViewerChanged(answer: DecisionAnswer): boolean {
  return (
    answer.kind === "answered" &&
    answer.status === 409 &&
    (answer.body as { viewerChanged?: unknown } | null)?.viewerChanged === true
  );
}

type SendOptions = {
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  routes?: Parameters<typeof decisionRequest>[1];
  /** Who opened the decision (the panel's viewer); sent in OPENED_BY_HEADER (see `openedByHeaderValue`). */
  openedBy?: string;
};

/**
 * Sends one decision and gives back its message. Never throws: a time-out
 * and a lost connection are messages too.
 */
export async function sendReviewDecision(
  decision: Decision,
  token: string,
  options: SendOptions = {},
): Promise<string> {
  return (await sendDecision(decision, token, options)).notice;
}

/** `sendReviewDecision`, also saying whether the web server answered with its own 409. */
async function sendDecision(
  decision: Decision,
  token: string,
  options: SendOptions,
): Promise<{ notice: string; viewerChanged: boolean }> {
  let openedByHeader: Record<string, string> = {};
  if (options.openedBy !== undefined) {
    try {
      openedByHeader = {
        [OPENED_BY_HEADER]: encodeURIComponent(await openedByHeaderValue(options.openedBy)),
      };
    } catch {
      // Nothing was sent, so this is certain, unlike a lost connection.
      return { notice: OPENED_BY_UNHASHABLE_MESSAGE, viewerChanged: false };
    }
  }
  const fetch = options.fetch ?? globalThis.fetch;
  const request = decisionRequest(decision, options.routes ?? ROUTES);
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? DECISION_TIMEOUT_MS;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetch(request.url, {
      method: request.method,
      headers: authHeaders(token, { "content-type": "application/json", ...openedByHeader }),
      body: request.body,
      signal: controller.signal,
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const answer: DecisionAnswer = { kind: "answered", status: response.status, body };
    return {
      notice: decisionMessage(decision, answer, options.openedBy),
      viewerChanged: isViewerChanged(answer),
    };
  } catch {
    return {
      notice: decisionMessage(
        decision,
        timedOut ? { kind: "timeout", afterMs: timeoutMs } : { kind: "network" },
      ),
      viewerChanged: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** What the panel keeps between clicks, for the person it acts for (`viewer`). */
export type DecisionState = {
  /**
   * Who opened the decision: on /admin, the signed-in person or the typed
   * token (admin/model/admin-access.ts, `viewerOf`), never the fixed word sent
   * in place of a session token, which is the same for every signed-in person.
   */
  viewer: string;
  /** The decision waiting for the reviewer's confirmation, if any. */
  asking: Decision | null;
  sending: boolean;
  notice: string | null;
};

/** Who is signed in just before a decision is sent, or that the page could not find out. */
export type ViewerCheck = { kind: "viewer"; viewer: string | null } | { kind: "failed" };

export type DecisionEvent =
  | { type: "ask"; decision: Decision }
  | { type: "cancel" }
  | { type: "send" }
  /** `notice` null: the message is shown outside the panel instead (`onPageNotice`). */
  | { type: "answered"; viewer: string; notice: string | null }
  | { type: "viewer"; viewer: string }
  /**
   * Someone else signed in, or the person signed out, after the decision was
   * opened. `notice` null: the message is shown outside the panel instead (`onPageNotice`).
   */
  | { type: "session-changed"; viewer: string | null; notice: string | null }
  /** Nothing was sent (the session could not be read); the question stays open. */
  | { type: "not-sent"; notice: string };

/** Said when the signed-in person changed between opening a decision and confirming it. */
export const SESSION_CHANGED_MESSAGE =
  "Who is signed in on this page changed since this decision was opened (someone signed in or out), so it was not sent and nothing was changed. If you are a reviewer, choose again from the list; if not, there is nothing here for you to decide.";
/** Said when the session could not be read just before sending. */
export const SESSION_UNCHECKED_MESSAGE =
  'Nothing was sent: the page could not check who is signed in (the request for your session failed, or took longer than 5 seconds). Choose "Yes, send it" to try again, or "Cancel".';

/**
 * Just before a decision is sent, the page reads the session again. This says
 * whether to go on (null) or what to do instead: drop the decision when the
 * person differs from the one who opened it, or keep it unsent when the
 * session could not be read.
 */
export function stopBeforeSend(openedBy: string, check: ViewerCheck): DecisionEvent | null {
  if (check.kind === "failed") return { type: "not-sent", notice: SESSION_UNCHECKED_MESSAGE };
  if (check.viewer === openedBy) return null;
  return { type: "session-changed", viewer: check.viewer, notice: SESSION_CHANGED_MESSAGE };
}

export const initialDecisionState = (viewer: string): DecisionState => ({
  viewer,
  asking: null,
  sending: false,
  notice: null,
});

/**
 * The panel's decision steps. A click asks first (nothing is sent until the
 * reviewer confirms); a changed viewer drops the half-made decision and its
 * message, which were another person's; an answer that arrives for an earlier
 * viewer is not shown.
 */
export function decisionReducer(state: DecisionState, event: DecisionEvent): DecisionState {
  switch (event.type) {
    case "ask":
      return state.sending ? state : { ...state, asking: event.decision, notice: null };
    case "cancel":
      return state.sending ? state : { ...state, asking: null };
    case "send":
      return state.asking ? { ...state, sending: true } : state;
    case "answered":
      return event.viewer === state.viewer
        ? { ...state, asking: null, sending: false, notice: event.notice }
        : state;
    case "viewer":
      return event.viewer === state.viewer ? state : initialDecisionState(event.viewer);
    case "session-changed":
      // Keyed to the new person at once, so the page's own update to them keeps this message.
      return { ...initialDecisionState(event.viewer ?? state.viewer), notice: event.notice };
    case "not-sent":
      return { ...state, sending: false, notice: event.notice };
  }
}

/**
 * Runs a session check, but gives up after `timeoutMs` (5 seconds by
 * default), reading the body included: a check that stalls, fails or throws
 * comes back as "failed", so the decision is not sent and the buttons are
 * usable again. When it gives up it also cancels the check (`signal`), so a
 * check that answers later cannot change the page (issue #240, item 2).
 */
export function checkViewerWithin(
  check: (signal?: AbortSignal) => Promise<ViewerCheck>,
  timeoutMs: number = SESSION_CHECK_TIMEOUT_MS,
): Promise<ViewerCheck> {
  const controller = new AbortController();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      controller.abort();
      resolve({ kind: "failed" });
    }, timeoutMs);
    const settle = (result: ViewerCheck) => {
      clearTimeout(timer);
      resolve(result);
    };
    check(controller.signal).then(settle, () => settle({ kind: "failed" }));
  });
}

/**
 * The panel's send step (components/ReviewQueuePanel.tsx calls it as it is,
 * with its own `dispatch` and list refresh): marks the decision as sending,
 * reads the session again within the time limit, stops if the person changed
 * or the check failed, otherwise sends the decision with who opened it, and
 * shows the answer. The list is read again in every case.
 *
 * After the web server's own 409 (someone else signed in, or the token
 * changed), the session is read again at once (`checkViewer`), so the page
 * follows the new person straight away rather than at the reviewer's next
 * choice (issue #236). That can hide this panel while the new person's staff
 * check runs, which would take its message with it, so the message goes to
 * `onPageNotice` when given: the page shows it outside the panel. The same
 * goes for a decision stopped before sending because the session changed
 * (issue #240, item 3).
 */
export async function runDecisionSend(step: {
  asking: Decision;
  /** Who opened the decision (the reducer's `viewer`). */
  openedBy: string;
  token: string;
  checkViewer?: (signal?: AbortSignal) => Promise<ViewerCheck>;
  dispatch: (event: DecisionEvent) => void;
  /** Reads the list again. */
  reread: () => void;
  fetch?: typeof globalThis.fetch;
  sessionCheckTimeoutMs?: number;
  /** Shows a message outside the panel, where a change of person does not hide it. */
  onPageNotice?: (message: string) => void;
}): Promise<void> {
  const { asking, openedBy, token, checkViewer, dispatch, reread } = step;
  dispatch({ type: "send" });
  /*
   * Read the session again first: if someone else signed in (or the person
   * signed out) since the decision was opened, it is dropped, not sent.
   */
  if (checkViewer) {
    const stop = stopBeforeSend(
      openedBy,
      await checkViewerWithin(checkViewer, step.sessionCheckTimeoutMs),
    );
    if (stop) {
      if (stop.type === "session-changed" && step.onPageNotice) {
        // The page follows the new session, which can hide this panel: show the message outside it (issue #240, item 3).
        step.onPageNotice(stop.notice ?? SESSION_CHANGED_MESSAGE);
        dispatch({ ...stop, notice: null });
      } else {
        dispatch(stop);
      }
      reread();
      return;
    }
  }
  // Never throws: a time-out or a lost connection comes back as a message too.
  const { notice, viewerChanged } = await sendDecision(asking, token, {
    fetch: step.fetch,
    openedBy,
  });
  if (viewerChanged && step.onPageNotice) {
    step.onPageNotice(notice);
    dispatch({ type: "answered", viewer: openedBy, notice: null });
  } else {
    // The reducer drops an answer meant for an earlier viewer, so the next person never sees it.
    dispatch({ type: "answered", viewer: openedBy, notice });
  }
  reread();
  // Follow the person behind the session now; a failed or slow check changes nothing here.
  if (viewerChanged && checkViewer)
    await checkViewerWithin(checkViewer, step.sessionCheckTimeoutMs);
}
