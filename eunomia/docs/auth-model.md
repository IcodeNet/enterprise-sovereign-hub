# Eunomia demo auth model

This document explains auth in plain terms for a senior engineer who is new to AI-agent stacks.

Problem
- AI demos often hide identity and scope rules in prompt text.
- That is unsafe and hard to reason about.
- We need explicit, inspectable auth at HTTP boundary.

Current model
- Header: `Authorization: Bearer demo-customer-001`
- API resolves token with a static map from env.
- Mapping rule at the HTTP boundary: `tokenId -> { customerId, role }`.
- Resolved identity is attached to request as:
  - `customerId`
  - `role` (`customer` or `reviewer`)
- Downstream agent/tool calls use this resolved scope, not user-provided body fields.

Important behavior
- If request body includes `customerId`, API ignores it.
- Missing/invalid token returns `401`.
- Role controls approval actions (reviewer-only decisions). Six routes are reviewer-only (`POST /v1/approvals/:approvalId/decision`, `PATCH /v1/challenges/:challengeId/status`, the Policy Studio's `GET /v1/dev/policy`, action `policy.view`, the Settings panel's `GET /v1/dev/settings` and the partner and key list's `GET /v1/dev/partners`, which both reuse `policy.view`, and the reviewer queue's `GET /v1/dev/review-queue`, which reuses `approval.decide`; a customer gets `403`), and one is customer-only (`POST /v1/writes/:writeId/confirm`, so a reviewer cannot confirm a customer's own request; a reviewer gets `403`). Developer-tool routes check no role, only the developer-tools switch (off means `404`); the four exceptions are the Policy Studio, the Settings panel, the partner and key list and the reviewer queue, the staff page `/admin`'s routes, which are reviewer only and served with developer tools on or off (E09, doc 23, section 3, items 5 and 9). Public API routes (`/public/v1`) take a platform key, not a person's token; the key's partner reaches only its own conversations, the write cards shown in them (issue #47), and only the customers granted to it (`platform-key grant-customer`; anything else answers `404`, see `docs/public-api.md`, "Customers a partner may act for"). These rules are written once, in `apps/api/src/auth/permissions.ts` (which role may perform each role-limited action, and "a customer sees only their own records; a reviewer sees everyone's"); a role-limited route names its action with `roleCheck("<action>")` from that file, as a `preHandler` step after the sign-in check, and that file decides. An action name the file does not list (only possible from untyped code) never runs: `roleCheck` naming one stops the server at start-up with a message that names the action and says to add it to `ACTION_ROLES` (issue #93), and a handler that asks `allowedOrRefused` about one answers `403` with `{ "error": "no role may perform this action" }`, the same shape as every other role refusal, never a crash. The full table of every route and who may use it is `ROLE_MATRIX` in `apps/api/src/auth/route-role-matrix.test.ts`, checked against the real route table; its signed-in and developer-tool rows come from `ANY_SIGNED_IN_ROUTES` (below).
- Realtime SSE requires bearer header auth. Query-string token auth is not accepted.
- Browser requests are origin-allowlisted through CORS.
- Outside tests, API startup fails closed when token-map env config is missing or invalid.

Which routes are open
- Each route opts into authentication with Fastify's `preHandler` option (a function that runs before the route's handler).
- The server refuses to start if any route has no marked sign-in check among its `preHandler` steps and is not listed in `OPEN_ROUTES` (`apps/api/src/auth/open-routes.ts`), naming the route. So a route written without a sign-in check stops the build instead of going live open.
- Only a `preHandler` marked as a sign-in check counts (`markSignInCheck` in `apps/api/src/auth/sign-in-check.ts`). The bearer-token check (`authenticateRequest`) and the platform-key check (`platformAuthenticator`, marked with `markPlatformKeyCheck`, which also marks it as a sign-in check) carry the mark, so a route whose only step is something else, such as an idempotency check, is refused at start-up.
- `apps/api/src/auth/route-auth-inventory.test.ts` checks that each route really answers 401, because the start-up guard checks the mark, not what the marked function does. It reads the server's real route table (developer tools and the public API switched on), sends every route a request with no credentials, and fails on any answer other than `401`, naming the route. It also holds the exact number of routes (52 with those options; 51 before the partner and key list's route, 50 before the Settings panel's, 49 before the Policy Studio's), so a new route makes the test fail until someone checks it is protected and updates the number.
- Five routes are open on purpose, each with its reason in `OPEN_ROUTES`: `GET /health` and `GET /ready` (container probes), `GET /v1/installation` (branding shown before sign-in), and two webhooks that check a signature inside the handler, `POST /v1/alerts/langfuse` and `POST /v1/inbound/:channel`.
- Adding a route to that list is a security decision; each entry says why the route is open.

Which signed-in routes check a role
- Role rules are deny by default at start-up too (E04, gap G2 in `docs/industrialisation/14-e04-policy-inventory.md`). The server refuses to start if a route a person signs in to (its `preHandler` steps include the bearer-token check) has no role check (`roleCheck` in `apps/api/src/auth/permissions.ts`) after its sign-in check and is not listed in `ANY_SIGNED_IN_ROUTES` (`apps/api/src/auth/role-routes.ts`) with the reason any signed-in person, customer or reviewer, may use it. The error names the route and both ways to fix it. So a forgotten role check stops the start, not only the pre-merge role matrix test.
- A route cannot be both listed and role-checked, and a role check placed before the sign-in check is refused, so the table and the routes cannot disagree.
- Platform-key routes (`/public/v1`) are left out: the caller is another system with a key, not a person with a role. Their check is marked apart (`markPlatformKeyCheck` in `apps/api/src/auth/sign-in-check.ts`); any other sign-in check counts as a person's, the safe default. The mark is accepted only on `/public/v1` itself and paths under it (`PUBLIC_API_PREFIX` in `role-routes.ts`): a platform-key check on any other path stops the start, so it cannot be used to slip a route past the role guard (issue #93).
- A HEAD route shares its GET's entry in `ANY_SIGNED_IN_ROUTES` only when Fastify added it itself beside that GET (registered straight after it, with the same handler and the same `preHandler` list). A HEAD route written by hand, on its own or named beside GET in one route, needs its own `HEAD <path>` entry or a role check (issue #93).
- A listed route that also declares a Fastify constraint (`constraints`, such as a host or a version) stops the start: the table names a method and a path only, so it cannot say which host it meant. Such a route needs a role check instead (issue #93).
- `GET /v1/traces/:traceId` and `GET /v1/realtime/stream` are listed as "signed-in" but are registered only while developer tools are on; with them off both answer `404` to a customer and a reviewer alike (`route-role-matrix.test.ts`).
- Being listed says nothing about whose records a route shows: those routes' handlers still show a customer only their own records and a reviewer everyone's. Adding a route to the list is a security decision; each entry says why.

Environment variables

Preferred:
- `EUNOMIA_AUTH_TOKENS_JSON`
- `EUNOMIA_ALLOWED_ORIGINS` (comma-separated exact `http(s)://host[:port]` origins)

Compatibility alias:
- `EUNOMIA_DEMO_TOKENS`

Origin allowlist rule
- `EUNOMIA_ALLOWED_ORIGINS` must contain origins only.
- Paths, query strings, or hash fragments are rejected at startup.
- Outside tests, startup fails closed when `EUNOMIA_ALLOWED_ORIGINS` is unset.
- Test runs (`NODE_ENV=test`) use `http://localhost:3000` as a local default.
- An origin not on the list gets no CORS headers (CORS, cross-origin resource sharing: the headers that tell a browser which other web addresses may call the API), and its preflight `OPTIONS` request answers `404`. An allowed origin may use `GET,HEAD,PUT,PATCH,POST,DELETE`; this list is set explicitly because `@fastify/cors` 11 narrowed its default to `GET,HEAD,POST`. No credentials header is sent: sign-in is a bearer token. `apps/api/src/cors.test.ts` pins each of these headers; the README's "Auth model (clear mental model)" section has the full list.

Auth startup rule
- Outside tests, API requires `EUNOMIA_AUTH_TOKENS_JSON` (or legacy `EUNOMIA_DEMO_TOKENS`).
- Missing/invalid token-map config stops startup (fail closed).
- Demo-token fallback is allowed only in tests (`NODE_ENV=test`).
- A bearer token is looked up only among the list's own entries (held in a `Map` in `apps/api/src/auth/auth.ts`). An entry without a non-empty `customerId` is left out of the list. An entry whose `role` is missing or is anything other than `reviewer` (for example `"admin"`) is treated as `customer`: its token is accepted, with the customer's rights only. A token that is not in the list answers `401`, whatever its name; `apps/api/src/auth/auth.test.ts` checks this with names such as `constructor` and `toString`.

Both use this JSON shape:

```json
{
  "demo-customer-001": { "customerId": "customer-001", "role": "customer" },
  "demo-reviewer-001": { "customerId": "reviewer-001", "role": "reviewer" }
}
```

Web app default token
- `NEXT_PUBLIC_EUNOMIA_BEARER_TOKEN`
- Legacy alias: `NEXT_PUBLIC_EUNOMIA_DEMO_TOKEN`

Why this is good for learning
- Identity is visible in one place.
- Scope derivation is deterministic.
- Security boundary is clear before adding model complexity.

What this is NOT
- Not OAuth 2.0
- Not OpenID Connect
- Not JWT signature verification

Not present in this demo
1) Signed JWT validation (JWKS). In progress (issue #3): `apps/api/src/auth/oidc-identity-resolver.ts` checks a provider's signed token (signature against the provider's published keys, issuer, audience, expiry; unsigned tokens refused). It is used whenever `EUNOMIA_OIDC_ISSUER`, `EUNOMIA_OIDC_AUDIENCE` and `EUNOMIA_OIDC_JWKS_URL` are set, and the token list is then ignored. In production the published demo tokens are refused unless `EUNOMIA_ALLOW_DEMO_SIGN_IN=on`.
2) Token expiry and rotation (provider tokens carry an expiry, checked by the resolver above once it is switched on).
3) Tenant and capability claims.
4) Auth decision audit logs.
5) Per-identity and per-channel rate limits.

Quick smoke check

```sh
curl -sS -X POST http://localhost:8787/v1/chat \
  -H "Authorization: Bearer demo-customer-001" \
  -H "Content-Type: application/json" \
  -d '{"message":"what is my balance"}'
```

Expected
- HTTP 200 with assistant reply.

If you get 401
- Verify token exists in `EUNOMIA_AUTH_TOKENS_JSON`.
- If you are testing from the web app, verify `NEXT_PUBLIC_EUNOMIA_BEARER_TOKEN` matches a token key in `EUNOMIA_AUTH_TOKENS_JSON`.
- Restart API after env changes.
