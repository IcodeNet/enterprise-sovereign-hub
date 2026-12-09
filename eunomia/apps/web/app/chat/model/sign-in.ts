/**
 * What the chat screen shows about signing in (decision 0003, step 3). Plain
 * rules with no React, so they can be tested alone. The web server decides who
 * is signed in; the browser only asks `GET /api/auth/session` and shows the answer.
 */

/** The web server's sign-in routes. They are not in ROUTES because they are never called with `fetch` and a token: the browser navigates to the first and submits a form to the second. */
export const SIGN_IN_PATH = "/api/auth/sign-in";
export const SIGN_OUT_PATH = "/api/auth/sign-out";
export const SESSION_PATH = "/api/auth/session";

/** What `GET /api/auth/session` says. `subject` is the provider's id for the signed-in person. */
export type SessionInfo = {
  signInEnabled: boolean;
  signedIn: boolean;
  subject?: string;
};

/** Reads the session answer; anything unexpected counts as "sign-in is off", so the screen stays as it was. */
export function parseSessionInfo(body: unknown): SessionInfo {
  if (typeof body !== "object" || body === null) return { signInEnabled: false, signedIn: false };
  const record = body as Record<string, unknown>;
  const signInEnabled = record.signInEnabled === true;
  const signedIn = signInEnabled && record.signedIn === true;
  return {
    signInEnabled,
    signedIn,
    ...(signedIn && typeof record.subject === "string" ? { subject: record.subject } : {}),
  };
}

/** The address that starts sign-in and brings the person back to `path` (a path on this site). */
export function signInHref(path: string): string {
  return `${SIGN_IN_PATH}?returnTo=${encodeURIComponent(path)}`;
}

/** True for the web server's "you are not signed in" answer: a 401 whose body is `{"error":"not signed in"}`. Any other 401 (for example from the API) is not this. */
export function isSessionEndedAnswer(status: number, body: unknown): boolean {
  return (
    status === 401 &&
    typeof body === "object" &&
    body !== null &&
    (body as { error?: unknown }).error === "not signed in"
  );
}

/** Said when a call shows the session is over. */
export const SESSION_ENDED_MESSAGE = "Your session has ended. Sign in again.";

export type SignInView =
  /** Sign-in is off (or not known yet): show nothing new, the demo profile switcher stays. */
  | { kind: "off" }
  | { kind: "signed-out"; href: string }
  | { kind: "signed-in"; subject: string }
  /** A call was refused as "not signed in" although the page thought someone was signed in (or nobody was). */
  | { kind: "ended"; href: string };

export function signInView(
  info: SessionInfo | null,
  sessionEnded: boolean,
  currentPath: string,
): SignInView {
  if (!info || !info.signInEnabled) return { kind: "off" };
  const href = signInHref(currentPath);
  if (sessionEnded) return { kind: "ended", href };
  if (info.signedIn) return { kind: "signed-in", subject: info.subject ?? "unknown" };
  return { kind: "signed-out", href };
}
