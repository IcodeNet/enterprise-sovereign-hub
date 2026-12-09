import * as client from "openid-client";
import { NextResponse } from "next/server";
import { forgetRenewal } from "./renewal";
import { refuseCrossSiteChange, expectedOrigin } from "./origin";
import {
  MIN_SESSION_SECRET_BYTES,
  clearSessionCookieHeaders,
  clearSignInCookieHeader,
  readStoredSession,
  sessionLifetimeEnded,
  readSignInRoundTrip,
  sessionCookieHeaders,
  signInCookieHeader,
  type Session,
} from "./session";

/**
 * Sign-in through the organisation's identity provider (decision 0003, step 2):
 * the authorisation-code flow with PKCE (a one-time secret that stops a stolen
 * sign-in code being used by anyone else), done by the web server so the tokens
 * never reach scripts on the page.
 */

/** A sign-in lasts at most 12 hours unless EUNOMIA_WEB_SESSION_MAX_HOURS says otherwise: a working day, so people sign in again each morning. */
const DEFAULT_SESSION_MAX_HOURS = 12;
/** The setting may not be longer than 720 hours (30 days): a longer-lived stolen cookie is the risk this limit exists to bound. */
const MAX_SESSION_MAX_HOURS = 720;
/** How long sign-out waits for the provider to revoke the refresh token: 3 s (3,000 ms); the person is signed out here either way. */
const REVOKE_TIMEOUT_MS = 3_000;

/** Used when EUNOMIA_WEB_OIDC_SCOPE is not set: "openid" gives an identity, "profile" the name, "offline_access" a refresh token to renew the sign-in. */
const DEFAULT_SCOPE = "openid profile offline_access";
/** If the provider does not say how long the access token lasts, assume 5 minutes (300 s): short, so a mistake errs towards signing in again. */
export const FALLBACK_TOKEN_LIFETIME_SECONDS = 300;
/** How long a provider's discovery answer is reused: 10 minutes (600 s), so a busy site does not ask on every request. */
const DISCOVERY_CACHE_MS = 600_000;

export type WebOidcSettings = {
  issuer: string;
  clientId: string;
  /** Absent for a public client (one that cannot keep a secret). */
  clientSecret?: string;
  /** The address the provider sends people back to: https://<this site>/api/auth/callback. */
  redirectUri: string;
  sessionSecret: string;
  /** Optional: the secret used before the last change. Only ever used to read sessions, never to write them, so the secret can be changed without signing everyone out. */
  previousSessionSecret?: string;
  /** The longest a sign-in lasts, in seconds, however often it is renewed. */
  sessionMaxSeconds: number;
  scope: string;
};

/** Thrown when the sign-in settings are partly set or wrong. The message names the setting and holds no secret. */
export class WebOidcConfigError extends Error {}

/**
 * Reads the settings at request time. Null means sign-in is off (none of the
 * required ones are set), so the demo token from the browser is used as before.
 * Setting some but not all is an error, never a silent "off".
 */
export function webOidcSettingsFromEnv(
  env: Record<string, string | undefined> = process.env,
): WebOidcSettings | null {
  const read = (name: string) => env[name]?.trim() ?? "";
  const issuer = read("EUNOMIA_WEB_OIDC_ISSUER");
  const clientId = read("EUNOMIA_WEB_OIDC_CLIENT_ID");
  const clientSecret = read("EUNOMIA_WEB_OIDC_CLIENT_SECRET");
  const redirectUri = read("EUNOMIA_WEB_OIDC_REDIRECT_URI");
  const sessionSecret = env.EUNOMIA_WEB_SESSION_SECRET ?? "";
  if (
    issuer === "" &&
    clientId === "" &&
    clientSecret === "" &&
    redirectUri === "" &&
    sessionSecret.trim() === ""
  ) {
    return null;
  }
  const missing = [
    ["EUNOMIA_WEB_OIDC_ISSUER", issuer],
    ["EUNOMIA_WEB_OIDC_CLIENT_ID", clientId],
    ["EUNOMIA_WEB_OIDC_REDIRECT_URI", redirectUri],
    ["EUNOMIA_WEB_SESSION_SECRET", sessionSecret.trim()],
  ]
    .filter(([, value]) => value === "")
    .map(([name]) => name);
  if (missing.length > 0) {
    throw new WebOidcConfigError(
      `Web sign-in is half configured: set ${missing.join(" and ")} as well.`,
    );
  }
  if (!URL.canParse(issuer)) {
    throw new WebOidcConfigError("EUNOMIA_WEB_OIDC_ISSUER is not a valid web address.");
  }
  if (!URL.canParse(redirectUri)) {
    throw new WebOidcConfigError("EUNOMIA_WEB_OIDC_REDIRECT_URI is not a valid web address.");
  }
  if (Buffer.byteLength(sessionSecret, "utf8") < MIN_SESSION_SECRET_BYTES) {
    throw new WebOidcConfigError(
      `EUNOMIA_WEB_SESSION_SECRET must be at least ${MIN_SESSION_SECRET_BYTES} bytes long (for example 64 random hex characters).`,
    );
  }
  const previousSessionSecret = env.EUNOMIA_WEB_SESSION_SECRET_PREVIOUS ?? "";
  if (
    previousSessionSecret.trim() !== "" &&
    Buffer.byteLength(previousSessionSecret, "utf8") < MIN_SESSION_SECRET_BYTES
  ) {
    throw new WebOidcConfigError(
      `EUNOMIA_WEB_SESSION_SECRET_PREVIOUS must be at least ${MIN_SESSION_SECRET_BYTES} bytes long (or left empty).`,
    );
  }
  const maxHoursText = read("EUNOMIA_WEB_SESSION_MAX_HOURS");
  const maxHours = maxHoursText === "" ? DEFAULT_SESSION_MAX_HOURS : Number(maxHoursText);
  if (!Number.isFinite(maxHours) || maxHours <= 0 || maxHours > MAX_SESSION_MAX_HOURS) {
    throw new WebOidcConfigError(
      `EUNOMIA_WEB_SESSION_MAX_HOURS must be a number of hours above 0 and at most ${MAX_SESSION_MAX_HOURS} (or left empty for ${DEFAULT_SESSION_MAX_HOURS}).`,
    );
  }
  return {
    issuer,
    clientId,
    ...(clientSecret ? { clientSecret } : {}),
    redirectUri,
    sessionSecret,
    ...(previousSessionSecret.trim() !== "" ? { previousSessionSecret } : {}),
    sessionMaxSeconds: Math.round(maxHours * 3600),
    scope: read("EUNOMIA_WEB_OIDC_SCOPE") || DEFAULT_SCOPE,
  };
}

/** Plain http is accepted only for a provider on this computer (local testing); anything else must use https, which the library enforces. */
function isLoopbackHttp(address: string): boolean {
  const url = new URL(address);
  return (
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]")
  );
}

type CachedConfiguration = { at: number; config: Promise<client.Configuration> };
const discoveryCache = new Map<string, CachedConfiguration>();

/** Finds the provider's addresses (discovery), reusing a recent answer. A failed lookup is not kept. */
export async function loadProviderConfiguration(
  settings: WebOidcSettings,
  now: number = Date.now(),
): Promise<client.Configuration> {
  const key = [settings.issuer, settings.clientId, settings.clientSecret ?? ""].join("\n");
  const cached = discoveryCache.get(key);
  if (cached && now - cached.at < DISCOVERY_CACHE_MS) return cached.config;
  const config = client.discovery(
    new URL(settings.issuer),
    settings.clientId,
    undefined,
    settings.clientSecret ? client.ClientSecretPost(settings.clientSecret) : client.None(),
    isLoopbackHttp(settings.issuer) ? { execute: [client.allowInsecureRequests] } : undefined,
  );
  discoveryCache.set(key, { at: now, config });
  config.catch(() => {
    if (discoveryCache.get(key)?.config === config) discoveryCache.delete(key);
  });
  return config;
}

/** Test hook: forget remembered discovery answers. */
export function resetProviderConfigurationCache(): void {
  discoveryCache.clear();
}

/**
 * Accepts only a path on this site. Anything else (a full address, one that
 * starts "//", a backslash, control characters) is refused so sign-in cannot
 * be used to send someone to another site. Null when not acceptable.
 */
export function safeReturnTo(value: string | null | undefined): string | null {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return null;
  const parsed = new URL(value, "http://same-site.invalid");
  if (parsed.origin !== "http://same-site.invalid") return null;
  // Check again after the parser has tidied the path: "/.//evil.example"
  // becomes "//evil.example", which a browser reads as another site.
  if (parsed.pathname.startsWith("//")) return null;
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

function withCookies(response: Response, cookies: string[]): Response {
  for (const cookie of cookies) response.headers.append("set-cookie", cookie);
  return response;
}

/** 303 ("see other"): the browser follows it with a plain GET, whatever the method was. */
function redirect(location: string, cookies: string[]): Response {
  return withCookies(new Response(null, { status: 303, headers: { location } }), cookies);
}

const json = (body: unknown, status: number, cookies: string[] = []) =>
  withCookies(NextResponse.json(body, { status }), cookies);

/** The settings for an auth route: a ready answer when sign-in is off or set up wrongly. */
function settingsOrAnswer(): { settings: WebOidcSettings } | { answer: Response } {
  try {
    const settings = webOidcSettingsFromEnv();
    if (!settings) return { answer: json({ error: "sign-in is not switched on" }, 404) };
    return { settings };
  } catch (error) {
    return { answer: json({ error: (error as Error).message }, 500) };
  }
}

/** GET /api/auth/sign-in: sends the browser to the provider's sign-in page. */
export async function handleSignIn(request: Request): Promise<Response> {
  const found = settingsOrAnswer();
  if ("answer" in found) return found.answer;
  const { settings } = found;
  const requested = new URL(request.url).searchParams.get("returnTo");
  const returnTo = requested === null ? "/" : safeReturnTo(requested);
  if (returnTo === null) return json({ error: "returnTo must be a path on this site" }, 400);
  try {
    const config = await loadProviderConfiguration(settings);
    const codeVerifier = client.randomPKCECodeVerifier();
    const state = client.randomState();
    const url = client.buildAuthorizationUrl(config, {
      redirect_uri: settings.redirectUri,
      scope: settings.scope,
      code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
      code_challenge_method: "S256",
      state,
    });
    return redirect(url.href, [
      signInCookieHeader(request, { codeVerifier, state, returnTo }, settings.sessionSecret),
    ]);
  } catch {
    return json({ error: "sign-in provider unavailable" }, 502);
  }
}

/** GET /api/auth/callback: the provider sends the person back here with a code. */
export async function handleCallback(request: Request): Promise<Response> {
  const found = settingsOrAnswer();
  if ("answer" in found) return found.answer;
  const { settings } = found;
  const clear = [clearSignInCookieHeader(request)];
  const roundTrip = readSignInRoundTrip(request, settings.sessionSecret);
  if (!roundTrip) {
    return json({ error: "sign-in was not started here or has expired; start again" }, 400, clear);
  }
  const query = new URL(request.url).searchParams;
  if (query.get("state") !== roundTrip.state) {
    return json({ error: "sign-in state does not match; start again" }, 400, clear);
  }
  if (query.get("error")) {
    return json({ error: "the provider refused the sign-in" }, 400, clear);
  }
  try {
    const config = await loadProviderConfiguration(settings);
    // The address is rebuilt from the setting, not from what this request says its host is.
    const callbackUrl = new URL(settings.redirectUri);
    callbackUrl.search = new URL(request.url).search;
    const tokens = await client.authorizationCodeGrant(config, callbackUrl, {
      pkceCodeVerifier: roundTrip.codeVerifier,
      expectedState: roundTrip.state,
    });
    const subject = tokens.claims()?.sub;
    if (!subject) return json({ error: "the provider did not say who signed in" }, 502, clear);
    const claims = tokens.claims();
    const nameClaim = [claims?.name, claims?.preferred_username, claims?.email].find(
      (value): value is string => typeof value === "string" && value.trim() !== "",
    );
    const nowSeconds = Math.floor(Date.now() / 1000);
    const session: Session = {
      accessToken: tokens.access_token,
      signedInAt: nowSeconds,
      // Capped at 100 characters: it is shown in the header and kept in the cookie.
      ...(nameClaim ? { name: nameClaim.trim().slice(0, 100) } : {}),
      ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
      expiresAt: nowSeconds + (tokens.expiresIn() ?? FALLBACK_TOKEN_LIFETIME_SECONDS),
      subject,
    };
    return redirect(roundTrip.returnTo, [
      ...sessionCookieHeaders(request, session, settings.sessionSecret),
      ...clear,
    ]);
  } catch {
    return json({ error: "sign-in failed; start again" }, 502, clear);
  }
}

/**
 * Asks the provider to cancel the refresh token, so a copy of the cookie cannot
 * be renewed after sign-out. Best effort: it only happens when the provider
 * publishes a revocation address, it is given 3 s, and a failure is logged (no
 * token in the message) and ignored, because the person is signed out here anyway.
 */
async function revokeRefreshToken(config: client.Configuration, refreshToken: string) {
  if (!config.serverMetadata().revocation_endpoint) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      client.tokenRevocation(config, refreshToken, { token_type_hint: "refresh_token" }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), REVOKE_TIMEOUT_MS);
      }),
    ]);
  } catch {
    console.warn("web sign-out: the provider did not confirm revoking the refresh token");
  } finally {
    clearTimeout(timer);
  }
}

/** POST /api/auth/sign-out: ends the session here and, if the provider has an end-session address, there too. */
export async function handleSignOut(request: Request): Promise<Response> {
  const found = settingsOrAnswer();
  if ("answer" in found) return found.answer;
  const { settings } = found;
  const refused = refuseCrossSiteChange(request, settings.redirectUri);
  if (refused) return refused;
  const cookies = [...clearSessionCookieHeaders(request), clearSignInCookieHeader(request)];
  const stored = readStoredSession(request, settings.sessionSecret, settings.previousSessionSecret);
  if (stored) forgetRenewal(stored.session);
  let location = "/";
  try {
    const config = await loadProviderConfiguration(settings);
    if (stored?.session.refreshToken) {
      await revokeRefreshToken(config, stored.session.refreshToken);
    }
    if (config.serverMetadata().end_session_endpoint) {
      location = client.buildEndSessionUrl(config, {
        client_id: settings.clientId,
        // Must be registered with the provider as an allowed address to return to after sign-out.
        post_logout_redirect_uri: `${expectedOrigin(settings.redirectUri)}/`,
      }).href;
    }
  } catch {
    // The provider cannot be reached: the session here is still ended.
  }
  return redirect(location, cookies);
}

/** GET /api/auth/session: whether someone is signed in and who. Never the tokens. */
export function handleSession(request: Request): Response {
  let settings: WebOidcSettings | null;
  try {
    settings = webOidcSettingsFromEnv();
  } catch (error) {
    return json({ error: (error as Error).message }, 500);
  }
  const noStore = { "cache-control": "no-store" };
  if (!settings) {
    return NextResponse.json({ signInEnabled: false, signedIn: false }, { headers: noStore });
  }
  // An expired access token with a refresh token still counts as signed in:
  // the next call renews it. This route never calls the provider itself.
  const stored = readStoredSession(request, settings.sessionSecret, settings.previousSessionSecret);
  const session =
    stored &&
    !sessionLifetimeEnded(stored.session, settings.sessionMaxSeconds) &&
    (Date.now() / 1000 < stored.session.expiresAt || stored.session.refreshToken !== undefined)
      ? stored.session
      : null;
  return NextResponse.json(
    session
      ? {
          signInEnabled: true,
          signedIn: true,
          subject: session.subject,
          ...(session.name ? { name: session.name } : {}),
          expiresAt: session.expiresAt,
        }
      : { signInEnabled: true, signedIn: false },
    { headers: noStore },
  );
}
