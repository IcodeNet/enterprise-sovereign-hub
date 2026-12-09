import { createHash } from "node:crypto";
import * as client from "openid-client";
import {
  FALLBACK_TOKEN_LIFETIME_SECONDS,
  loadProviderConfiguration,
  type WebOidcSettings,
} from "./oidc";
import type { Session } from "./session";

/**
 * Getting a new access token without asking the person to sign in again
 * (decision 0003, step 3). The web server sends the session's refresh token to
 * the provider (the "refresh grant") and stores what comes back.
 */

/**
 * Renew when the access token has less than 60 seconds left, not only when it
 * has expired. A token that is valid when the web server checks it could
 * otherwise run out on its way to the API, and the call would fail with a 401
 * that the person did not cause.
 */
export const RENEW_MARGIN_SECONDS = 60;
/** How long we wait for the provider to answer a renewal: 10 s (10,000 ms), like the calls to the API. */
const RENEWAL_TIMEOUT_MS = 10_000;
/** What tests change (the clock and the wait); `resetRenewals` puts them back. */
export const renewalTuning = { now: () => Date.now(), timeoutMs: RENEWAL_TIMEOUT_MS };
/**
 * A finished renewal is remembered for 30 s (30,000 ms). The browser keeps
 * sending the old cookie until it has received the new one, so a request that
 * arrives just after the renewal finished still carries the old refresh token.
 * Providers that give a new refresh token each time would refuse the old one
 * and the person would be signed out, so these late requests get the same result.
 */
const REUSE_RESULT_MS = 30_000;

export type RenewalResult =
  | { ok: true; session: Session }
  /** "refused": the provider answered and said no (for example the refresh token was revoked or has expired). "unavailable": no usable answer (provider down, timed out, or not reachable). */
  | { ok: false; reason: "refused" | "unavailable" };

type Entry = { promise: Promise<RenewalResult>; finishedAt: number | null };
const renewals = new Map<string, Entry>();

/**
 * Who is renewing: the person plus a fingerprint (SHA-256 hash) of the refresh
 * token, so the token itself is not kept as a map key and two different
 * sessions of one person never share a result.
 */
function sessionKey(session: Session): string {
  return createHash("sha256")
    .update(`${session.subject}\n${session.refreshToken ?? ""}`)
    .digest("hex");
}

/** Test hook: forget remembered renewals. */
export function resetRenewals(): void {
  renewals.clear();
  renewalTuning.now = () => Date.now();
  renewalTuning.timeoutMs = RENEWAL_TIMEOUT_MS;
}

/** Drops what is remembered for this session (used at sign-out), so its old refresh token cannot be answered from memory. */
export function forgetRenewal(session: Session): void {
  renewals.delete(sessionKey(session));
}

async function renewOnce(settings: WebOidcSettings, session: Session): Promise<RenewalResult> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<RenewalResult>((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, reason: "unavailable" }),
      renewalTuning.timeoutMs,
    );
  });
  const attempt = (async (): Promise<RenewalResult> => {
    try {
      const config = await loadProviderConfiguration(settings);
      const tokens = await client.refreshTokenGrant(config, session.refreshToken as string);
      return {
        ok: true,
        session: {
          accessToken: tokens.access_token,
          // Some providers keep the same refresh token and leave it out of the answer.
          refreshToken: tokens.refresh_token ?? session.refreshToken,
          expiresAt:
            Math.floor(Date.now() / 1000) + (tokens.expiresIn() ?? FALLBACK_TOKEN_LIFETIME_SECONDS),
          subject: session.subject,
          // The original sign-in time and name carry over: renewing does not restart the session's lifetime.
          signedInAt: session.signedInAt,
          ...(session.name ? { name: session.name } : {}),
        },
      };
    } catch (error) {
      // A "client error" with a status below 500 is the provider saying no; anything else means no usable answer.
      const refused =
        error instanceof client.ResponseBodyError && error.status >= 400 && error.status < 500;
      return { ok: false, reason: refused ? "refused" : "unavailable" };
    }
  })();
  return Promise.race([attempt, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Renews the session's access token. Only one renewal runs at a time for the
 * same session inside this server process: requests that need one together
 * wait for the same answer, so the provider is asked once.
 *
 * Limit: this is a map in this process's memory. With several copies of the web
 * app behind one address, two copies can renew the same session at the same
 * moment, and a provider that gives a new refresh token each time may refuse
 * the second. That ends the session (the person signs in again). See "Known
 * limits" in docs/decisions/0003-web-sign-in-through-the-provider.md. The 30 s
 * reuse above also means the provider's own "this refresh token was used twice"
 * alarm is not raised for requests inside that window.
 */
export function renewSession(
  settings: WebOidcSettings,
  session: Session,
  now: number = renewalTuning.now(),
): Promise<RenewalResult> {
  if (!session.refreshToken) return Promise.resolve({ ok: false, reason: "refused" });
  for (const [key, entry] of renewals) {
    if (entry.finishedAt !== null && now - entry.finishedAt >= REUSE_RESULT_MS)
      renewals.delete(key);
  }
  const key = sessionKey(session);
  const existing = renewals.get(key);
  if (existing) return existing.promise;
  const entry: Entry = { promise: renewOnce(settings, session), finishedAt: null };
  renewals.set(key, entry);
  void entry.promise.then((result) => {
    // A failure is forgotten at once; a success is kept briefly (see REUSE_RESULT_MS).
    if (result.ok) entry.finishedAt = renewalTuning.now();
    else if (renewals.get(key) === entry) renewals.delete(key);
  });
  return entry.promise;
}
