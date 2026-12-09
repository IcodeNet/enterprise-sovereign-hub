# 0003 How the web app signs people in through the organisation's identity provider

Status: **proposed 2026-12-09** (E02, enterprise authentication and authorisation, issue #3 follow-up). Work goes ahead with option A, in the steps below, unless the owner chooses otherwise.

## Where things stand

- Since PR #31, the API accepts tokens signed by the organisation's identity provider when `EUNOMIA_OIDC_*` is set. OIDC is OpenID Connect, the standard behind "sign in with Microsoft / Google / Okta".
- The web app (`apps/web`, Next.js) still signs in with a fixed demo token, in two ways:
  - `NEXT_PUBLIC_EUNOMIA_BEARER_TOKEN` (`app/chat/model/api.ts`) is built into the JavaScript sent to the browser, so anyone who opens the page can read it.
  - The browser sends that token on every call, in the `Authorization` header.
- Calls take two paths:
  - Chat, challenges, approvals and traces go through the web app's own server routes (`app/api/*`), which forward the header to the API.
  - Everything else goes straight from the browser to the API: the realtime stream, goal, models, profiles, installation and the developer tools.

## What sign-in must do

- Send the person to the provider's sign-in page and back. This is the authorisation-code flow with PKCE, a one-time secret that stops a stolen sign-in code from being used by anyone else.
- Keep the token where a script injected into the page can't read it. A token readable from the page is the main way such sessions are stolen.
- Renew the token before it expires, without asking the person to sign in again.
- Sign out: end the session in the web app, and at the provider where the provider supports it.
- Keep the demo tokens working for local development and tests (the API still refuses them in production, PR #31).

## Options

| Option | How it works | Token where scripts can read it? | Work |
|---|---|---|---|
| **A. The web server signs in for the browser** (a "backend for frontend", BFF) | The Next.js server does the provider flow, keeps the tokens in its own session and gives the browser only an encrypted, `HttpOnly` cookie that scripts cannot read. Every call to the API goes through the web server, which adds the token. | No | Medium: a sign-in route, a callback route, a session cookie, and server routes for the calls that go straight to the API today, including the realtime stream |
| B. The browser signs in itself (a single-page-app flow) | A library in the browser does the provider flow and keeps the token in memory. The browser calls the API directly, as most calls do today. | Yes, while the page is open | Smaller, but every script on the page can read the token, and silent renewal depends on the browser allowing the provider's cookies (Safari and Firefox increasingly block them) |
| C. A sign-in proxy in front of both (for example oauth2-proxy) | A separate service does the sign-in and adds the token to each request. | No | Least code here, but one more service to deploy and run for every installation |

## Recommendation: A

- It is the only option that keeps tokens away from scripts on the page and needs no extra service.
- It is the pattern the guidance for browser apps now recommends: the IETF's draft "OAuth 2.0 for Browser-Based Applications" ranks a backend for frontend first.
- The web app already has server routes for half of its calls.
- Library: `openid-client`, by the author of `jose`, which the API already uses to check tokens. It does discovery, the code flow with PKCE, and token renewal.

## Steps (one small PR each)

1. Route every browser call through the web server. Today half go straight to the API; add server routes for the rest, including the realtime stream. No sign-in change yet. Tests: every call the browser makes goes to `/api/...`.
2. Add sign-in and sign-out with `openid-client`, switched on by settings (`EUNOMIA_WEB_OIDC_*`):
   - a sign-in route and a callback route;
   - an encrypted `HttpOnly`, `Secure`, `SameSite=Lax` session cookie;
   - the server routes add the session's token;
   - without the settings, the demo token stays (development and tests).
3. Renew the token before it expires, and handle "session ended" in the chat screen with a "sign in again" prompt.
4. Remove the demo token from the browser bundle: `NEXT_PUBLIC_EUNOMIA_BEARER_TOKEN` becomes a server-only setting for development.

## Not in scope

- Which provider an installation uses: Entra ID, Okta, Google, Keycloak and others all work the same way.
- Roles inside the provider: the API reads them from the token (`EUNOMIA_OIDC_ROLES_CLAIM`, PR #30).
