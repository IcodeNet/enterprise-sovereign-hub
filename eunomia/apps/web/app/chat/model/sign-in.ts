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
  /** The person's name from the provider, when it gave one. */
  name?: string;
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
    ...(signedIn && typeof record.name === "string" && record.name !== ""
      ? { name: record.name }
      : {}),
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

/** Said when a call shows that a session which was signed in has ended. */
export const SESSION_ENDED_MESSAGE = "Your session has ended. Sign in again.";
/** Said when a call is refused and nobody was signed in to begin with. */
export const SIGN_IN_PROMPT_MESSAGE = "Please sign in.";

export type SignInView =
  /** Sign-in is off (or not known yet): show nothing new, the demo profile switcher stays. */
  | { kind: "off" }
  /** `prompted`: a call has already been refused as "not signed in", so say so. */
  | { kind: "signed-out"; href: string; prompted: boolean }
  /** `subject` is the provider's id for the person; `name` is shown when the provider gave one. */
  | { kind: "signed-in"; subject: string; name?: string }
  /** A call was refused as "not signed in" after the page had shown someone signed in. */
  | { kind: "ended"; href: string };

export function signInView(
  info: SessionInfo | null,
  sessionEnded: boolean,
  currentPath: string,
): SignInView {
  if (!info || !info.signInEnabled) return { kind: "off" };
  const href = signInHref(currentPath);
  if (info.signedIn) {
    return sessionEnded
      ? { kind: "ended", href }
      : {
          kind: "signed-in",
          subject: info.subject ?? "unknown",
          ...(info.name ? { name: info.name } : {}),
        };
  }
  return { kind: "signed-out", href, prompted: sessionEnded };
}
