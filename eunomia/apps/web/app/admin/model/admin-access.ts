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
import type { SessionInfo } from "../../chat/model/sign-in";

/** The route the page asks to learn whether the person is staff: the Policy Studio, reviewers only. */
export const STAFF_CHECK_ROUTE = "/api/dev/policy";

/**
 * With sign-in on, the web server takes the token from the session cookie
 * and ignores the browser's header (apps/web/app/api/_lib/upstream-auth.ts),
 * so the page sends this fixed word instead of a token it does not have.
 */
export const SESSION_TOKEN = "signed-in-session";

/** What the staff check answered for one token: an HTTP status, or no answer at all. */
export type StaffCheck = { token: string; status: number } | { token: string; failed: true };

export type AdminAccess =
  /** Still finding out (the session or the staff check is on its way). */
  | { kind: "checking" }
  /** Sign-in is off: the person gives their staff token. `rejected`: the last one was not accepted. */
  | { kind: "needs-token"; rejected: boolean }
  /** Sign-in is on and nobody is signed in (or the session has ended). */
  | { kind: "signed-out" }
  /** Signed in, but not staff: a customer. */
  | { kind: "not-staff" }
  /** Staff: the panels are drawn. */
  | { kind: "staff" }
  /** The check could not be made; `message` says why, in words. */
  | { kind: "unavailable"; message: string };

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

/** What the page shows, from the session (null while it loads), the typed token and the last check. */
export function adminAccess(
  session: SessionInfo | null,
  typedToken: string,
  check: StaffCheck | null,
): AdminAccess {
  if (session === null) return { kind: "checking" };
  if (session.signInEnabled && !session.signedIn) return { kind: "signed-out" };
  const token = tokenToCheck(session, typedToken);
  if (token === null) return { kind: "needs-token", rejected: false };
  // A check made with another token says nothing about this one.
  if (check === null || check.token !== token) return { kind: "checking" };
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
      return { kind: "not-staff" };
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
      return "You are signed in, but this page is for staff only. Nothing here is shown to customers.";
    case "unavailable":
      return access.message;
    case "checking":
      return "Checking who you are…";
    case "staff":
      return null;
  }
}
