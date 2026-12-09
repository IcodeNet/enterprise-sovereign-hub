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
 */
export type UpstreamAuth =
  | {
      ok: true;
      authorization: string | null;
      /** `Set-Cookie` values the route must put on its answer (empty when the session did not change). */
      setCookies: string[];
    }
  | { ok: false; response: Response };

const notSignedIn = (cookies: string[] = []): UpstreamAuth => {
  const response = NextResponse.json({ error: "not signed in" }, { status: 401 });
  for (const cookie of cookies) response.headers.append("set-cookie", cookie);
  return { ok: false, response };
};

export async function resolveUpstreamAuth(
  request: Request,
  options: { allowAnonymous?: boolean } = {},
): Promise<UpstreamAuth> {
  let settings;
  try {
    settings = webOidcSettingsFromEnv();
  } catch (error) {
    if (!(error instanceof WebOidcConfigError)) throw error;
    return { ok: false, response: NextResponse.json({ error: error.message }, { status: 500 }) };
  }
  if (!settings) {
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

  if (now < session.expiresAt - RENEW_MARGIN_SECONDS) {
    // A session opened with the previous secret is written again with the current one.
    return {
      ok: true,
      authorization: `Bearer ${session.accessToken}`,
      setCookies: stored.sealedWithPreviousSecret
        ? sessionCookieHeaders(request, session, settings.sessionSecret)
        : [],
    };
  }

  if (options.allowAnonymous) {
    // An open call does not need a token, so it never starts a renewal.
    return {
      ok: true,
      authorization: now < session.expiresAt ? `Bearer ${session.accessToken}` : null,
      setCookies: [],
    };
  }

  const clear = () => clearSessionCookieHeaders(request);
  if (!session.refreshToken) return notSignedIn(clear());

  const renewed = await renewSession(settings, session);
  if (!renewed.ok && renewed.reason === "unavailable" && now < session.expiresAt) {
    // The provider is down but the current token still works: carry on with it rather than signing the person out for an outage.
    console.warn(
      "web sign-in: the provider could not be reached to renew a session; the current token is still valid, so it is used",
    );
    return { ok: true, authorization: `Bearer ${session.accessToken}`, setCookies: [] };
  }
  if (!renewed.ok) {
    console.warn(
      renewed.reason === "refused"
        ? "web sign-in: the provider refused to renew a session; the person must sign in again"
        : "web sign-in: the provider could not be reached to renew a session; the person must sign in again, and the API was not called",
    );
    return notSignedIn(clear());
  }
  try {
    return {
      ok: true,
      authorization: `Bearer ${renewed.session.accessToken}`,
      setCookies: sessionCookieHeaders(request, renewed.session, settings.sessionSecret),
    };
  } catch {
    console.warn(
      "web sign-in: a renewed session was too large to store; the person must sign in again",
    );
    return notSignedIn(clear());
  }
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
  options: { allowAnonymous?: boolean },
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
