# 0003 How the web app signs people in through the organisation's identity provider

Status: **proposed 2026-12-09** (E02, enterprise authentication and authorisation, issue #3 follow-up). Work goes ahead with option A, in the steps below, unless the owner chooses otherwise.

## Where things stand

- The API accepts tokens signed by the organisation's identity provider when `EUNOMIA_OIDC_*` is set. This came in with PR #30 (the token checker) and PR #31 (switching it on). OIDC is OpenID Connect, the standard behind "sign in with Microsoft / Google / Okta".
- The web app (`apps/web`, Next.js) still signs in with a fixed demo token, in three ways:
  - `NEXT_PUBLIC_EUNOMIA_BEARER_TOKEN` (`app/chat/model/api.ts`) is built into the JavaScript sent to the browser, so anyone who opens the page can read it;
  - the browser sends that token on every call, in the `Authorization` header;
  - the demo profile switcher changes which token the browser uses. The chat hooks restart when the token changes.
- Only four calls go through the web app's own server routes (`app/api/*`): chat, challenges, one approval, and one trace.
- About two dozen calls go straight from the browser to the API:
  - the realtime stream, a live feed of events that the browser reads over one long-lived request (`/v1/realtime/stream`);
  - goal, models, profiles, installation, feedback (`/v1/feedback`) and confirming a write request (`/v1/writes/:id/confirm`);
  - the developer tools under `/v1/dev`. Some of these build their paths at run time (`useChatTurns.ts`, `useExperiments.ts`).
- `/v1/installation` (branding and settings) is open by design and needs no sign-in.

## What sign-in must do

- Send the person to the provider's sign-in page and back. This is the authorisation-code flow with PKCE, a one-time secret that stops a stolen sign-in code being used by anyone else.
- Keep the token where a script injected into the page can't read it. A token readable from the page is the main way such sessions are stolen.
- Renew the token before it expires, without asking the person to sign in again.
- Sign out: end the session in the web app and, where the provider supports it, at the provider too (its "end session" address).
- Keep the demo tokens and the profile switcher working for local development and tests. The API still refuses the demo tokens in production (PR #31).

## Options

| Option | How it works | Can a script on the page read the token? | Work |
|---|---|---|---|
| **A. The web server signs in for the browser** (a "backend for frontend", BFF) | The Next.js server does the provider flow and keeps the tokens. The browser gets only a session cookie that scripts cannot read (`HttpOnly`). Every call to the API goes through the web server, which adds the token. | No | The most: a sign-in route, a callback route and a session, plus server routes for the two dozen direct calls, including the realtime stream |
| B. The browser signs in itself (a single-page-app flow) | A library in the browser does the provider flow and keeps the token in memory. The browser calls the API directly, as most calls do today. | Yes, while the page is open | Less, but every script on the page can read the token. Renewing it silently relies on the browser sending the provider's cookies from inside another site, which Safari and Firefox increasingly block. |
| C. A sign-in proxy in front of both (for example oauth2-proxy) | A separate service does the sign-in and adds the token to each request. | No | The least code here, but one more service to deploy and run for every installation |

## Recommendation: A

- It is the only option that keeps tokens away from scripts on the page and needs no extra service.
- The IETF's guidance for browser apps, the draft "OAuth 2.0 for Browser-Based Applications", describes a backend for frontend as the most secure of its patterns. Confirm against the current draft when step 2 starts.
- Library: `openid-client`, by the author of `jose`, which the API already uses to check tokens. It handles finding the provider's settings, the code flow with PKCE, and token renewal. Confirm against its documentation when step 2 starts.

## What A has to get right

- **Cross-site requests.** With a cookie session, another site can make the browser send the cookie. `SameSite=Lax` (the browser leaves the cookie off most requests started by other sites) is not enough on its own. Every server route that changes something (POST, PUT, PATCH, DELETE) also checks that the request's `Origin` header is the web app's own address.
- **The realtime stream through the web server.** The browser already reads it with `fetch`, so a server route can pass it through. That route must:
  - send each event on at once, not buffered or compressed;
  - stop the upstream request when the browser goes away;
  - keep the connection open on the hosting platform.
- **Where the session lives.** Access and refresh tokens together can exceed the 4 KB limit on a single cookie. Choose between two designs:
  - a small cookie holding only a session id, with the tokens in a server-side store. The API's PostgreSQL works, and it is needed anyway when more than one copy of the web app runs;
  - an encrypted cookie split across several cookies.

  Either way, the encryption or signing key comes from a secret setting and can be rotated. When the provider gives a new refresh token on each renewal, two requests renewing at once must not lock each other out: one renews, the other waits.
- **The demo profile switcher.** In development the browser no longer holds a token, so the switcher sends the chosen demo profile to the web server, which picks the matching demo token. In production the switcher is off.

## Steps (small PRs; step 1 is split by feature)

1. Route every browser call through the web server. No sign-in change yet. One PR per group:
   - (a) goal, models, profiles, installation, feedback, confirming a write request;
   - (b) the realtime stream, with the points above;
   - (c) the developer tools.

   Tests: no browser code calls the API's address directly.

   Status: step 1a (the everyday calls) is done, in pull request #38. Step 1b (the realtime stream) is done, in pull request #39. Step 1c (the developer tools) is done, in pull request #40. Step 1 is complete: no browser call goes straight to the API any more. Follow-up (issue #41): playing a scored dataset from the developer view used to need a longer wait (4 minutes 50 seconds) on the web server, because the API answered only when every row was played; the API now answers at once and the page reads progress from a second route, so that special case is gone and every developer route waits the usual 10 seconds.
2. Sign-in and sign-out with `openid-client`, switched on by settings (`EUNOMIA_WEB_OIDC_ISSUER`, `EUNOMIA_WEB_OIDC_CLIENT_ID`, `EUNOMIA_WEB_OIDC_CLIENT_SECRET` and the session secret, all documented in `apps/web/.env.example`):
   - a sign-in route, a callback route and the session (as decided above);
   - the `Origin` check on changes;
   - the server routes add the session's token;
   - signing out also ends the session at the provider;
   - without the settings, the demo token and the profile switcher stay.

   Status: Step 2 (sign-in and sign-out) is done, in pull request #43. The chat screen's "Sign in" button and "sign in again" prompt came with step 3.
3. Renew the token before it expires, one renewal at a time. Show "sign in again" in the chat screen when the session ends.

   Status: Step 3 (token renewal, the sign-in controls in the chat screen, and the cookie hardening) is done, in pull request #45. A token with less than 60 seconds left is renewed with the refresh token before the call goes on; if the provider refuses, or cannot be reached once the token has actually expired, the session is cleared and the call answers 401 "not signed in" without calling the API; if it cannot be reached while the token is still valid, the session is kept and the current token is used. Requests that need a renewal at the same moment share one (a finished renewal is also reused for 30 seconds, because the browser still sends the old cookie until it has the new one). The chat screen shows "Sign in" when signed out, "Signed in as" with the person's name (from the provider's name, username or email; the id only in a tooltip) and "Sign out" when signed in, "Please sign in." when nobody is signed in, and "Your session has ended. Sign in again." when a signed-in session ends. With sign-in on, the demo profile switcher is hidden, because the web server ignores the browser's token. `EUNOMIA_WEB_SESSION_SECRET_PREVIOUS` lets the session secret be changed without signing everyone out (not if the old one leaked), and at most 8 cookie pieces are read for a session. A sign-in also has an absolute lifetime, `EUNOMIA_WEB_SESSION_MAX_HOURS` (12 hours by default): the sign-in time is kept in the session and renewal never restarts it, so after that the person signs in again. Signing out also asks the provider to revoke the refresh token, where it offers that. Sessions from step 2 carry no sign-in time, so anyone signed in then signs in once more after this change.
4. Take the demo token out of the browser bundle: `NEXT_PUBLIC_EUNOMIA_BEARER_TOKEN` becomes a server-only setting for development.

## Known limits of step 2 (from its critical review), to settle in step 3 or later

- Sessions are kept only in the cookie. Signing out clears the browser's copy and asks the provider to revoke the refresh token (best effort: only if the provider has a revocation address, and a failure is logged and ignored). A copy of the cookie taken before sign-out can therefore still be used until its access token expires, and, if the provider did not revoke, until the refresh token stops working or the session reaches its absolute lifetime (`EUNOMIA_WEB_SESSION_MAX_HOURS`, 12 hours by default). A server-side session list, with an id in the cookie, would let sign-out end it everywhere at once.
- The cookie names have no `__Host-` prefix. With the prefix, browsers only accept the cookie from this exact site over https, so a neighbouring subdomain could not plant its own session.
- Renewal is one at a time only inside one web server process. With several copies of the web app, two copies can renew the same session at once, and a provider that gives a new refresh token each time may refuse the second, which signs the person out. Fixing that needs the server-side session list above (or sticky routing of a person to one copy).
- The 30-second reuse of a finished renewal means the provider's own "this refresh token was used twice" alarm is not raised for requests inside that window.
- If the provider cannot be reached while the access token still has time left, the person stays signed in on the current token; the session ends only when it has actually expired.
- The realtime stream is checked when it connects. A stream already open is not cut when its token expires; the next connection renews the token first. (Since E11, an open stream is ended after at most 10 minutes and the browser reconnects, so an expired token is noticed within that time; [doc 19](../industrialisation/19-e11-resilience-inventory.md), section 1.10.)
- `EUNOMIA_WEB_SESSION_SECRET` must be random, for example from `openssl rand -base64 48`. A memorable phrase of 32 characters is accepted, but it is weak.
- A half-configured app answers sign-in requests with a 500 that names the missing setting names. No secrets are shown.

## Not in scope

- Which provider an installation uses. Microsoft Entra ID, Okta, Google, and Keycloak (an open-source identity server) all work the same way.
- Roles inside the provider: the API reads them from the token (`EUNOMIA_OIDC_ROLES_CLAIM`, PR #30).
