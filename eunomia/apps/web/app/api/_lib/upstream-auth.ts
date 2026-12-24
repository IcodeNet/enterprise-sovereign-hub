import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { WebOidcConfigError, webOidcSettingsFromEnv } from "./oidc";
import { refuseCrossSiteChange } from "./origin";
import { RENEW_MARGIN_SECONDS, renewSession } from "./renewal";
import {
  clearSessionCookieHeaders,
  readStoredSession,
  sessionCookieHeaders,
  sessionLifetimeEnded,
} from "./session";

/**
 * Decides which Authorization header a server route sends to the API.
 *  - Sign-in off: whatever the browser sent (the demo token), as before.
 *  - Sign-in on: the signed-in session's access token, and the browser's own
 *    Authorization header is ignored. If the token has expired, or will within
 *    a minute, it is renewed first (see renewal.ts) and the new session goes
 *    back to the browser in `setCookies`. No session, or a session that cannot
 *    be renewed, gives 401 and the API is not called. Changing calls also pass
 *    the cross-site `Origin` check (403).
 *  - A reviewer's decision (`requireOpenedBy`): the page says who opened the
 *    decision in the OPENED_BY_HEADER header, and the call goes on only when
 *    that is the person behind the request now (`openedByRefusal`). This check
 *    stays in the web server: the header is never passed to the API. With
 *    sign-in on it runs after the session's expiry check and renewal, so a
 *    session that has ended or cannot be renewed gets 401 first (issue #236).
 */
export type UpstreamAuth =
  | {
      ok: true;
      authorization: string | null;
      /** `Set-Cookie` values the route must put on its answer (empty when the session did not change). */
      setCookies: string[];
      /**
       * Sign-in on: who the call is made for, `signed-in:<subject>` (the same
       * form as the page's viewer, `viewerOf`). Absent with sign-in off, and
       * for an open call made with no session (issue #240, item 4).
       */
      viewer?: string;
    }
  | { ok: false; response: Response };

const notSignedIn = (cookies: string[] = []): UpstreamAuth => {
  const response = NextResponse.json({ error: "not signed in" }, { status: 401 });
  for (const cookie of cookies) response.headers.append("set-cookie", cookie);
  return { ok: false, response };
};

/**
 * The header a decision request carries to say who opened the decision,
 * written with encodeURIComponent so any character is safe in a header:
 *  - sign-in on: the page's viewer (apps/web/app/admin/model/admin-access.ts,
 *    `viewerOf`), `signed-in:<subject>`;
 *  - sign-in off: `token-sha256:<hex>`, the SHA-256 hash (a fixed-length
 *    fingerprint that cannot be turned back into the token) of the typed
 *    token, never the token itself, so a log that hides `Authorization` but
 *    not this header does not show the token (issue #236). See
 *    `tokenOpenedBy`.
 * Only the web server reads it; forward.ts passes on no header but
 * content-type and idempotency-key, so it never reaches the API.
 */
export const OPENED_BY_HEADER = "x-eunomia-opened-by";

/** Said when the person behind the request is not the one who opened the decision (sign-in on). */
export const OPENED_BY_CHANGED_ERROR =
  "Another person signed in before this was sent, so nothing was sent. If you are a reviewer, choose again from the list; if not, there is nothing here for you to decide.";

/** Said when the token sent is not the one the decision was opened with (sign-in off: nobody signs in). */
export const OPENED_BY_TOKEN_CHANGED_ERROR =
  "The token changed before this was sent, so nothing was sent. If the new token is a reviewer's, choose again from the list; if not, there is nothing here for you to decide.";

/**
 * The opened-by value for a token with sign-in off: `token-sha256:` and the
 * token's SHA-256 hash in lower-case hex. The page makes the same value with
 * Web Crypto (apps/web/app/chat/model/review-decision.ts, `openedByHeaderValue`).
 * With sign-in off the browser supplies both the token and this header, so
 * the check only confirms that the two agree; it proves nothing about who
 * the person is.
 */
export function tokenOpenedBy(token: string): string {
  return `token-sha256:${createHash("sha256").update(token, "utf8").digest("hex")}`;
}

/**
 * Compares who opened a decision (the page's OPENED_BY_HEADER) with who is
 * behind the request now (`current`, in the same form). Gives the answer to
 * send instead of the API's, or null when they match. Missing or unreadable:
 * 400; different: 409 with `viewerChanged: true`, so the page can say so.
 * Either way, nothing reaches the API.
 */
export function openedByRefusal(
  request: Request,
  current: string,
  changedError: string = OPENED_BY_CHANGED_ERROR,
): Response | null {
  const raw = request.headers.get(OPENED_BY_HEADER);
  let openedBy: string | null = null;
  try {
    openedBy = raw === null ? null : decodeURIComponent(raw);
  } catch {
    openedBy = null;
  }
  if (openedBy === null || openedBy === "") {
    return NextResponse.json(
      { error: "The request did not say who opened this decision, so it was not sent." },
      { status: 400 },
    );
  }
  if (openedBy !== current) {
    return NextResponse.json({ error: changedError, viewerChanged: true }, { status: 409 });
  }
  return null;
}

/** The bearer token in a request's Authorization header, or null when there is none. */
function bearerToken(request: Request): string | null {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "");
  const token = match?.[1]?.trim() ?? "";
  return token === "" ? null : token;
}

export async function resolveUpstreamAuth(
  request: Request,
  options: {
    allowAnonymous?: boolean;
    /** A reviewer's decision: go on only for the person who opened it (see `openedByRefusal`). */
    requireOpenedBy?: boolean;
  } = {},
): Promise<UpstreamAuth> {
  let settings;
  try {
    settings = webOidcSettingsFromEnv();
  } catch (error) {
    if (!(error instanceof WebOidcConfigError)) throw error;
    return { ok: false, response: NextResponse.json({ error: error.message }, { status: 500 }) };
  }
  if (!settings) {
    if (options.requireOpenedBy) {
      // Sign-in off: the token is the only thing that says who is calling.
      const token = bearerToken(request);
      if (token === null) return notSignedIn();
      const refused = openedByRefusal(request, tokenOpenedBy(token), OPENED_BY_TOKEN_CHANGED_ERROR);
      if (refused) return { ok: false, response: refused };
    }
    return { ok: true, authorization: request.headers.get("authorization"), setCookies: [] };
  }

  const refused = refuseCrossSiteChange(request, settings.redirectUri);
  if (refused) return { ok: false, response: refused };

  const stored = readStoredSession(request, settings.sessionSecret, settings.previousSessionSecret);
  if (!stored) {
    return options.allowAnonymous
      ? { ok: true, authorization: null, setCookies: [] }
      : notSignedIn();
  }
  const { session } = stored;
  const now = Date.now() / 1000;

  if (sessionLifetimeEnded(session, settings.sessionMaxSeconds, now)) {
    // Too old to keep, however valid its tokens still are: the person signs in again.
    return options.allowAnonymous
      ? { ok: true, authorization: null, setCookies: clearSessionCookieHeaders(request) }
      : notSignedIn(clearSessionCookieHeaders(request));
  }

  /*
   * A reviewer's decision: the opened-by check runs only once the session is
   * known to be usable (in time, or renewed), so an ended session gets 401
   * first (issue #236). The same form as the page's viewer (`viewerOf`):
   * someone else signed in since the decision was opened? A renewal that
   * already happened keeps its cookies on the 409, or a provider that gives
   * a new refresh token each time would sign the person out.
   */
  const openedByChecked = (usable: Extract<UpstreamAuth, { ok: true }>): UpstreamAuth => {
    // Every call made with this session says whose it is (the staff check reports it: issue #240).
    const auth = { ...usable, viewer: `signed-in:${session.subject}` };
    if (!options.requireOpenedBy) return auth;
    const otherPerson = openedByRefusal(request, `signed-in:${session.subject}`);
    if (!otherPerson) return auth;
    for (const cookie of auth.setCookies) otherPerson.headers.append("set-cookie", cookie);
    return { ok: false, response: otherPerson };
  };

  if (now < session.expiresAt - RENEW_MARGIN_SECONDS) {
    // A session opened with the previous secret is written again with the current one.
    return openedByChecked({
      ok: true,
      authorization: `Bearer ${session.accessToken}`,
      setCookies: stored.sealedWithPreviousSecret
        ? sessionCookieHeaders(request, session, settings.sessionSecret)
        : [],
    });
  }

  if (options.allowAnonymous) {
    // An open call does not need a token, so it never starts a renewal.
    return openedByChecked({
      ok: true,
      authorization: now < session.expiresAt ? `Bearer ${session.accessToken}` : null,
      setCookies: [],
    });
  }

  const clear = () => clearSessionCookieHeaders(request);
  if (!session.refreshToken) return notSignedIn(clear());

  const renewed = await renewSession(settings, session);
  if (!renewed.ok && renewed.reason === "unavailable" && now < session.expiresAt) {
    // The provider is down but the current token still works: carry on with it rather than signing the person out for an outage.
    console.warn(
      "web sign-in: the provider could not be reached to renew a session; the current token is still valid, so it is used",
    );
    return openedByChecked({
      ok: true,
      authorization: `Bearer ${session.accessToken}`,
      setCookies: [],
    });
  }
  if (!renewed.ok) {
    console.warn(
      renewed.reason === "refused"
        ? "web sign-in: the provider refused to renew a session; the person must sign in again"
        : "web sign-in: the provider could not be reached to renew a session; the person must sign in again, and the API was not called",
    );
    return notSignedIn(clear());
  }
  let renewedCookies: string[];
  try {
    renewedCookies = sessionCookieHeaders(request, renewed.session, settings.sessionSecret);
  } catch {
    console.warn(
      "web sign-in: a renewed session was too large to store; the person must sign in again",
    );
    return notSignedIn(clear());
  }
  return openedByChecked({
    ok: true,
    authorization: `Bearer ${renewed.session.accessToken}`,
    setCookies: renewedCookies,
  });
}

/**
 * Runs a route's work with the resolved authorisation and makes sure the
 * renewed session cookies are on whatever answer comes back, including an
 * error answer: a renewal that happened must never be lost, or a provider that
 * gives a new refresh token each time would sign the person out. For a stream,
 * the cookies are set on the answer before it is returned.
 */
export async function withUpstreamAuth(
  request: Request,
  options: { allowAnonymous?: boolean; requireOpenedBy?: boolean },
  handler: (auth: Extract<UpstreamAuth, { ok: true }>) => Promise<Response>,
): Promise<Response> {
  const auth = await resolveUpstreamAuth(request, options);
  if (!auth.ok) return auth.response;
  let response: Response;
  try {
    response = await handler(auth);
  } catch (error) {
    // The renewal already happened: its cookies must still reach the browser.
    console.error(`web route failed after sign-in checks: ${(error as Error)?.name ?? "error"}`);
    response = NextResponse.json({ error: "internal error" }, { status: 500 });
  }
  for (const cookie of auth.setCookies) response.headers.append("set-cookie", cookie);
  return response;
}
