/**
 * Who may see the staff page, `/admin` (E09, issue #10; doc 23,
 * docs/industrialisation/23-e09-admin-portal-inventory.md, section 3, item 9).
 *
 * The page decides nothing itself. It asks the API, through the web app's
 * own pass-through, for the Policy Studio (`GET /api/dev/policy`, which the
 * API serves only to the action `policy.view`, reviewers only), and reads the
 * answer's status:
 * - 200: the person is staff, so the staff panels are drawn;
 * - 403: signed in, but not staff (a customer): "staff only", no data;
 * - 401: not signed in, or the token was not accepted: "staff only", no data.
 * Each panel then reads its own route, which checks the role again, so a
 * wrong answer here could at worst draw an empty panel, never show data the
 * API would refuse.
 *
 * "Staff" means the reviewer role today: the only role the code knows besides
 * the customer (apps/api/src/auth/identity.ts). Whether to add an
 * administrator role is doc 23, item 7, an owner decision.
 */
import { parseSessionInfo, SESSION_PATH, type SessionInfo } from "../../chat/model/sign-in";

/** The route the page asks to learn whether the person is staff: the Policy Studio, reviewers only. */
export const STAFF_CHECK_ROUTE = "/api/dev/policy";

/**
 * With sign-in on, the web server takes the token from the session cookie
 * and ignores the browser's header (apps/web/app/api/_lib/upstream-auth.ts),
 * so the page sends this fixed word instead of a token it does not have.
 */
export const SESSION_TOKEN = "signed-in-session";

/**
 * The session as the page knows it: null while it loads, the web server's
 * answer once it came, or SESSION_FAILED when the request for it failed (no
 * answer, or an answer that was not a success). A failed request is not "sign-in
 * is off": with sign-in on, a token typed in would be ignored by the web server.
 */
export const SESSION_FAILED = "session-failed";
export type SessionState = SessionInfo | null | typeof SESSION_FAILED;

/**
 * Asks the web server who is signed in (`GET /api/auth/session`). Never
 * throws: no answer, or an answer that is not a success, comes back as
 * SESSION_FAILED, so the page can offer to try again.
 */
export async function readSession(
  fetch: typeof globalThis.fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<SessionInfo | typeof SESSION_FAILED> {
  try {
    const response = await fetch(SESSION_PATH, { cache: "no-store", signal });
    if (!response.ok) return SESSION_FAILED;
    const info = parseSessionInfo(await response.json());
    // Cancelled while the body was read: the caller has given up on this answer.
    return signal?.aborted ? SESSION_FAILED : info;
  } catch {
    return SESSION_FAILED;
  }
}

/**
 * Numbers each session read, so only the newest may change what the page
 * holds: an older read that answers late is dropped, and can never put back a
 * session that a newer read has replaced (issue #240, item 2).
 */
export function sessionReads(): { begin: () => number; isLatest: (read: number) => boolean } {
  let latest = 0;
  return { begin: () => ++latest, isLatest: (read) => read === latest };
}

/**
 * The session check made just before a decision is sent (the staff page's
 * `checkViewer`; model/review-decision.ts, `stopBeforeSend`). It reads the
 * session again and says who is signed in now. It changes the page's session
 * (`commit`) only when the person changed, and only when this read is still
 * the newest and was not cancelled (`signal`: the check's time limit ran
 * out); otherwise it answers "failed" and changes nothing, so a check that
 * timed out cannot overwrite newer state (issue #240, item 2).
 */
export async function checkSessionViewer(step: {
  /** The session the page holds now; null while it loads. */
  current: SessionInfo | null;
  typedToken: string;
  reads: ReturnType<typeof sessionReads>;
  commit: (session: SessionInfo) => void;
  signal?: AbortSignal;
  read?: (signal?: AbortSignal) => Promise<SessionInfo | typeof SESSION_FAILED>;
}): Promise<{ kind: "viewer"; viewer: string | null } | { kind: "failed" }> {
  const { current, typedToken, reads, commit, signal } = step;
  if (current && !current.signInEnabled) {
    return { kind: "viewer", viewer: viewerOf(current, typedToken) };
  }
  const read = reads.begin();
  const fresh = await (step.read ?? ((s) => readSession(globalThis.fetch, s)))(signal);
  // Cancelled, or overtaken by a newer read: this answer is dropped.
  if (signal?.aborted || !reads.isLatest(read)) return { kind: "failed" };
  if (fresh === SESSION_FAILED) return { kind: "failed" };
  const now = viewerOf(fresh, typedToken);
  // Someone else signed in, or the person signed out: the page follows the new session.
  if (current === null || now !== viewerOf(current, typedToken)) commit(fresh);
  return { kind: "viewer", viewer: now };
}

/**
 * Who the page is acting for, so a staged decision can be tied to that person
 * (model/review-decision.ts). With sign-in on, the signed-in person's id from
 * the provider (`subject`); with sign-in off, the typed token itself (the only
 * thing that says who it is). Null when nobody is signed in or no token was
 * given. The fixed SESSION_TOKEN cannot do this job: it is the same word for
 * every signed-in person.
 */
export function viewerOf(session: SessionInfo, typedToken: string): string | null {
  if (session.signInEnabled) {
    return session.signedIn ? `signed-in:${session.subject ?? "unknown"}` : null;
  }
  const token = typedToken.trim();
  return token === "" ? null : `token:${token}`;
}

/**
 * What the staff check answered for one viewer (`viewerOf`): an HTTP status,
 * or no answer at all. It is kept under the viewer, not the token sent: with
 * sign-in on the token is the fixed SESSION_TOKEN for every signed-in person,
 * so a check kept under it would carry one person's "staff" over to the next
 * (issues #227 and #231).
 */
export type StaffCheck = { viewer: string; status: number } | { viewer: string; failed: true };

/**
 * The answer header in which the web server names who the staff check was
 * made for, with sign-in on (`signed-in:<subject>`, encodeURIComponent'd).
 * The same name as CHECKED_AS_HEADER in apps/web/app/api/_lib/forward.ts (a
 * test checks that they match).
 */
export const CHECKED_AS_HEADER = "x-eunomia-checked-as";

/**
 * The staff check's answer, kept under the person it was made for (issue
 * #240, item 4). With sign-in on, the web server checks whoever the session
 * cookie belongs to at that moment, which may not be the person the page read
 * earlier (`asked`), so the answer is kept under the person the server names
 * in CHECKED_AS_HEADER. A 200 that names nobody is not trusted as "staff" for
 * anyone. With sign-in off the page sends the token itself, so the answer
 * belongs to `asked`.
 */
export function staffCheckFrom(
  asked: string,
  signInEnabled: boolean,
  status: number,
  checkedAs: string | null,
): StaffCheck {
  if (!signInEnabled) return { viewer: asked, status };
  let named: string | null = null;
  try {
    named = checkedAs === null || checkedAs === "" ? null : decodeURIComponent(checkedAs);
  } catch {
    named = null;
  }
  if (named !== null) return { viewer: named, status };
  return status === 200 ? { viewer: asked, failed: true } : { viewer: asked, status };
}

export type AdminAccess =
  /** Still finding out (the session or the staff check is on its way). */
  | { kind: "checking" }
  /** Sign-in is off: the person gives their staff token. `rejected`: the last one was not accepted. */
  | { kind: "needs-token"; rejected: boolean }
  /** Sign-in is on and nobody is signed in (or the session has ended). */
  | { kind: "signed-out" }
  /**
   * Signed in, but not staff: a customer. `canChangeToken`: sign-in is off, so
   * the person typed that token and may give another one.
   */
  | { kind: "not-staff"; canChangeToken: boolean }
  /** Staff: the panels are drawn. */
  | { kind: "staff" }
  /** The check could not be made; `message` says why, in words. */
  | { kind: "unavailable"; message: string }
  /** The request for the session failed, so the page cannot tell whether sign-in is on; it offers Retry. */
  | { kind: "session-failed" };

/**
 * The token the page checks and the panels read with: the session's fixed
 * word with sign-in on and someone signed in, the typed token with sign-in
 * off, or null when there is nothing to check yet.
 */
export function tokenToCheck(session: SessionInfo, typedToken: string): string | null {
  if (session.signInEnabled) return session.signedIn ? SESSION_TOKEN : null;
  const token = typedToken.trim();
  return token === "" ? null : token;
}

/**
 * What the page shows, from the session (null while it loads), the typed
 * token and the last check. "staff" only when the last check was made for
 * the viewer the page has now: after someone else signs in, the page waits
 * for that person's own check.
 */
export function adminAccess(
  session: SessionState,
  typedToken: string,
  check: StaffCheck | null,
): AdminAccess {
  if (session === null) return { kind: "checking" };
  if (session === SESSION_FAILED) return { kind: "session-failed" };
  if (session.signInEnabled && !session.signedIn) return { kind: "signed-out" };
  const token = tokenToCheck(session, typedToken);
  if (token === null) return { kind: "needs-token", rejected: false };
  // A check made for another person (or another typed token) says nothing about this one.
  if (check === null || check.viewer !== viewerOf(session, typedToken)) return { kind: "checking" };
  if ("failed" in check) {
    return {
      kind: "unavailable",
      message: "The staff page could not reach the server. Try again.",
    };
  }
  switch (check.status) {
    case 200:
      return { kind: "staff" };
    case 401:
      return session.signInEnabled
        ? { kind: "signed-out" }
        : { kind: "needs-token", rejected: true };
    case 403:
      return { kind: "not-staff", canChangeToken: !session.signInEnabled };
    case 404:
      return {
        kind: "unavailable",
        message:
          "This server does not serve the staff panels: its API is older than the staff page.",
      };
    default:
      return {
        kind: "unavailable",
        message: `The staff check could not be made (HTTP ${check.status}). Try again shortly.`,
      };
  }
}

/** The sentence under "Staff only" for each state that shows no panel. */
export function staffOnlyMessage(access: AdminAccess): string | null {
  switch (access.kind) {
    case "needs-token":
      return access.rejected
        ? "That token was not accepted. Enter a staff token to continue."
        : "Enter your staff token to continue.";
    case "signed-out":
      return "Sign in with a staff account to continue.";
    case "not-staff":
      return access.canChangeToken
        ? "That token belongs to a customer, and this page is for staff only. Nothing here is shown to customers. To use a staff token, choose Change token."
        : "You are signed in, but this page is for staff only. Nothing here is shown to customers.";
    case "session-failed":
      return "The staff page could not find out whether sign-in is on for this server (the request for your session failed). Try again.";
    case "unavailable":
      return access.message;
    case "checking":
      return "Checking who you are…";
    case "staff":
      return null;
  }
}
