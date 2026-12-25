# Changelog

What changed in Eunomia, for people who run it or build on it, newest first.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/): changes
are grouped under **Added** (new things), **Changed** (things that now behave
differently) and **Fixed** (things that were wrong). New changes go under
**Unreleased** until a version is released.

Every package in this workspace is still version `0.1.0` and nothing has been
released or published yet. How versions will be numbered, and when this file gets a
line, is a proposal waiting for the owner: [`docs/versioning.md`](docs/versioning.md).

Each `#` number below is a pull request (a reviewed change) in this repository; the
link opens it. "The partner API" means `/public/v1`, the API a partner's own system
calls with a platform key (a secret key issued to that partner, described in
[`docs/public-api.md`](docs/public-api.md)).

## Unreleased

Everything that has landed since the first version of Eunomia (`0.1.0`), from
9 to 15 December 2026.

### Read before upgrading

- **Follow [`docs/upgrading.md`](docs/upgrading.md)**, which puts the notes below in
  order, and try the upgrade first with `pnpm upgrade:check --from <the commit you run>`.
  An installation that ran without `EUNOMIA_DATABASE_URL` kept approvals, traces and the
  policy audit log in files under `apps/api/data/`; the new version does not import
  those files into the database.
- **A database now belongs to one installation.** On its first start against a
  database, the API records its installation id in the new table
  `installation_record`, and a server with another id then refuses to start on that
  database. The id is the new setting `EUNOMIA_INSTALLATION_ID` when set, otherwise
  `EUNOMIA_INSTALLATION` (default `eunomia`). An existing database is recorded on its
  first start after the upgrade, with no step of its own. If you ran two installations,
  or switched `EUNOMIA_INSTALLATION`, on one database, the second one now stops at
  start-up: give it its own database. Set `EUNOMIA_INSTALLATION_ID` before the first
  start if you want an id other than the installation's name; changing it later needs
  the step in [`docs/upgrading.md`](docs/upgrading.md), section 7. (E03, gap G8 of
  [doc 24](docs/industrialisation/24-e03-tenant-isolation-inventory.md))
- **The staff panels' routes are now served in production.** `GET /v1/dev/policy`,
  `GET /v1/dev/settings` and `GET /v1/dev/partners` used to exist only while
  developer tools were on; they are now served with developer tools on or off, for
  the new staff page `/admin`. Their role check is unchanged: reviewers only
  (`policy.view`), a customer gets 403 and nobody signed in 401. Nothing they answer
  is new, and none carries a secret or a key's hash. (E09, [doc 23](docs/industrialisation/23-e09-admin-portal-inventory.md), section 3, item 9) ([#208](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/208))
- **The reviewer queue and its decision routes now answer in production, for
  reviewers.** `GET /v1/dev/review-queue` is served with developer tools on or off,
  for the staff page `/admin` (the owner's decision, 24 December 2026), so a reviewer in
  production can read every customer's waiting approvals and open challenges, and
  decide them from the page through `POST /v1/approvals/:approvalId/decision` and
  `PATCH /v1/challenges/:challengeId/status` (always served; now listed with the
  staff page's routes). Role checks unchanged: reviewers only, a customer gets 403
  and nobody signed in 401. (E09, [doc 23](docs/industrialisation/23-e09-admin-portal-inventory.md), section 3, item 5) ([#213](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/213))
- **Approvals have a new status, `executing`.** `GET /v1/approvals/:approvalId` and the
  decision route can now answer `status: "executing"`: approved, and a server is
  running it. Anything that reads approval statuses should treat it as still in
  progress, like `approved`. Replace every API server at once (no rolling deploy, as
  [`docs/upgrading.md`](docs/upgrading.md) already says): a server on the older version
  does not claim before running, so beside a new one an action could still run twice.
  A server's claim is stored on the record as `executionStartedAt` (when it was claimed)
  and `executionClaimId` (a random id for that claim); neither is sent in any answer.
  After upgrading, reload open chat and staff pages (ask customers and staff to): an
  older page reads `executing` as finished and stops watching the request. A reload
  does not bring back the outcome of an approval that was still waiting: the reloaded
  page no longer follows that request. Staff can check it in the reviewer queue on
  `/admin` while it waits for a decision, and with the
  [runbook](docs/runbooks/approval-stuck-executing.md) if it stays `executing`.
- **The sign-in token list must be a JSON object.** The sign-in token list
  (`EUNOMIA_AUTH_TOKENS_JSON`) must be a JSON object of token entries; a list in any
  other shape now stops start-up, as a missing list does. An entry whose role is
  missing or unknown counts as `customer` ([docs/auth-model.md](docs/auth-model.md)). ([#224](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/224))
- **Production needs a database.** With `NODE_ENV=production` the API refuses to
  start unless `EUNOMIA_DATABASE_URL` (the PostgreSQL address) is set, so approvals,
  traces and the policy audit log are never kept only in files on one server's disk.
  To keep files on purpose, set `EUNOMIA_ALLOW_FILE_STORES=on`; the API then warns
  at start. ([#16](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/16))
- **Start-up needs a sign-in setting and allowed origins.** The API (outside tests)
  will not start without a way to sign people in and `EUNOMIA_ALLOWED_ORIGINS` (the
  web addresses allowed to call it from a browser, comma-separated). The sign-in
  setting is either organisation sign-in (OIDC, OpenID Connect: people sign in
  through the company's own identity provider; set `EUNOMIA_OIDC_ISSUER`,
  `EUNOMIA_OIDC_AUDIENCE` and `EUNOMIA_OIDC_JWKS_URL`) or a sign-in token list in
  `EUNOMIA_AUTH_TOKENS_JSON` (which tokens are accepted and whose they are). The two
  required settings were already needed in `0.1.0` but were not written down; the
  README's "Run it" now says so ([#152](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/152)).
  New: in production a token list that contains the demo tokens published in this
  repository is refused, because anyone could use them; `EUNOMIA_ALLOW_DEMO_SIGN_IN=on`
  allows them for a showcase on purpose
  ([#31](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/31)).
- **The API answers 503 when the database is down.** A message to the web chat, the
  inbound channel or the partner API that cannot reach the database now gets
  `503 Service Unavailable` with a `Retry-After` header (how many seconds to wait
  before trying again), instead of a `500` error. Usually nothing was done, so the same
  request can be sent again; the exception is a partner API message whose turn opened a
  handover to a person before its record failed to save, where a retry can open a second
  one ([issue #220](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/220)). A client should honour the wait and retry
  ([#134](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/134)). A lost
  database connection no longer stops the API, and `/ready` (the address a container
  platform asks "can this copy serve?") answers "not ready" while it is gone
  ([#116](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/116),
  [#122](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/122)).
- **Several API copies share state only through PostgreSQL.** Rate limits, the
  inbound replay check (which refuses a message id it has already seen), idempotent
  replies (the same answer to a retried request instead of a second action) and the
  model and tool breakers (which stop calling a failing service for a while) are kept
  in the database when there is one. Without a database each copy keeps its own in
  memory, so running more than one copy needs PostgreSQL. One breaker, the intent
  classifier's (the step that decides what a message is about), still stays in each
  copy's memory
  ([#136](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/136),
  [#138](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/138),
  [#143](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/143),
  [#147](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/147)).
- **Partner data is upgraded on first start; stop every old server first.** Each
  partner now owns its keys, conversations and write requests, and may act only for
  customers granted to it. The first start on the new version adds the tables and
  columns this needs and grants each partner the customers it already has
  conversations with; customers added later need `platform-key grant-customer`. Do
  not replace servers one at a time: a server still on the old version ignores which
  partner owns what. The steps are in
  [`docs/public-api.md`, "Customers a partner may act for"](docs/public-api.md#customers-a-partner-may-act-for)
  ([#48](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/48),
  [#58](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/58),
  [#62](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/62)).

### Added

- The installation record (E03, multi-tenancy and data isolation; section 4, item 4 of
  [doc 24](docs/industrialisation/24-e03-tenant-isolation-inventory.md), first part).
  `apps/api/src/shared/installation-record.ts` runs before the API builds its stores:
  it records the installation on a database with none, carries on when the record
  matches, and stops with a plain message naming `EUNOMIA_DATABASE_URL`,
  `EUNOMIA_INSTALLATION` and `EUNOMIA_INSTALLATION_ID` when it does not. A database that
  cannot be reached is retried (half a second, doubling up to 30 seconds) and nothing is
  served until the check passes. A problem that waiting cannot fix stops the start at
  once with exit code 1 and a message that never shows the address or password: an
  address that cannot be read, a refused log-in (PostgreSQL error class 28) or a missing
  permission (PostgreSQL error 42501). The start order is now `startServer` in
  `server.ts`: a refused check means the server is never built. Tested offline
  (`installation-record.test.ts`, `server-start.test.ts`) and on PostgreSQL
  (`installation-record-postgres.test.ts`, which also starts the real server on another
  installation's database). Not yet: file mode, the operator
  commands, and refusing a second tenant in file mode (no tenant exists yet).

- A test that lists every place the API keeps data and how each is kept separate
  between owners (E03, multi-tenancy and data isolation; the owner is the customer,
  the partner, or both). `apps/api/src/shared/store-isolation.inventory.test.ts` reads
  every `create table` statement in the API's source (TypeScript, JavaScript and SQL)
  and every default file under `data/` wherever it is declared (`server.ts`, the
  spend ledger and the policy audit log's anchor files), with no database, and fails when a table or file is added
  or removed without a line saying which test proves one owner cannot reach another's
  records, or which gap in
  [doc 24](docs/industrialisation/24-e03-tenant-isolation-inventory.md) (section 3)
  it falls under. Nothing the API does changes (doc 24, section 4, item 2)
  ([#249](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/249)).
- An upgrade check and an upgrade guide: `pnpm upgrade:check` starts an older version
  (default the E00 baseline of 9 December 2026: the commit recorded by E00, the audit
  and baseline workstream, in
  [doc 12](docs/industrialisation/12-e00-baseline-gates.md), the starting point of the
  industrialisation work; or `--from <commit>`) on a throwaway
  database, writes conversations through the partner API, then starts this version on
  the same database and checks the data still reads, retried messages get their stored
  reply, new messages are served and no table or column was dropped. It compares rows
  (by count and by primary key) straight after the upgrade, before its own new writes,
  as well as at the end; it chooses the key and the customer grant to suit the older
  version (with or without partners and grants); and the throwaway API listens on
  127.0.0.1 only (follow-up to the review of
  [#218](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/218)).
  [`docs/upgrading.md`](docs/upgrading.md) gathers the upgrade notes in the order to
  follow them ([doc 22](docs/industrialisation/22-e12-packaging-inventory.md), section 4, item 10)
  ([#212](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/212)).
- A staff page, `/admin`, served in production as well as in development. A signed-in
  reviewer reads the Policy Studio, the Settings panel and the partner and key list
  there (read only), and, where developer tools are on, the Installation panel. A
  customer, or anyone not signed in, sees a plain "Staff only" section and no data.
  With web sign-in off the page asks for the staff token. Unit tests:
  `apps/web/app/admin/model/admin-access.test.ts` and
  `apps/web/app/admin/components/StaffOnlyNotice.test.ts`; browser tests:
  `staff-role-matrix.spec.ts`, `dev-tools-off/staff-panels-off.spec.ts` and
  `accessibility.spec.ts`. (E09, [doc 23](docs/industrialisation/23-e09-admin-portal-inventory.md), section 3, item 9) ([#208](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/208))
- Organisation sign-in (OIDC) for the API, and for the web app through its own
  server: sign in and out, automatic token renewal and a "sign in again" prompt
  ([#30](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/30),
  [#31](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/31),
  [#43](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/43),
  [#45](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/45)).
- `@eunomia/client`, a typed TypeScript client for the partner API, generated from
  its specification. It is used inside this workspace only and is not published
  (proprietary since 23 Dec 2026, see `LICENSE`; publishing is a separate owner
  decision)
  ([#50](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/50)).
- Customer grants for partners: `platform-key grant-customer`, `revoke-customer` and
  `list-customers`, and `platform-key --help` that works without a database
  ([#58](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/58),
  [#152](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/152)).
- A read-only Policy Studio page that shows today's rules, with a fingerprint (a
  short code that changes whenever a rule file changes) for each rule set, also
  recorded on every turn (one question and its answer)
  ([#96](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/96),
  [#99](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/99)).
- A read-only Settings panel for reviewers, beside the Policy Studio in the
  developer view: whether a database is configured (yes or no), the strict audit
  outcomes, both rate limits, the spend guard, where shared state is kept, open
  model quota breakers and when they close, how many web origins are allowed, and
  the build version. Values only, never a secret
  ([#190](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/190)).
- A read-only partner and key list for reviewers, under the Settings panel in the
  developer view (`GET /v1/dev/partners`): every partner named by a platform key
  or a customer grant, each key's name, scope, status, created, expiry, revoked
  and last-used times, and the customers each partner may act for. Never a key's
  secret or its hash
  ([#202](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/202)).
- A reviewer queue for reviewers, on the staff page `/admin`, served in production
  too (`GET /v1/dev/review-queue`): the approvals waiting for a decision (still
  pending and not expired) and the challenges not yet closed, oldest first, each
  field with its meaning. A reviewer approves or rejects a request, or moves a
  challenge to "in review" or "closed", from the panel, after confirming; the page
  sends it through two new web pass-throughs to the API's existing decision
  routes, which keep their own reviewer-only checks (`approval.decide`,
  `challenge.setStatus`). No new permission or rule. After deciding, the panel
  says what actually happened: ran, rejected, expired, approved but could not
  run, or already decided by someone else (the approval decision's answer now
  carries `outcome`; exactly one call is credited with a decision, even two sent
  at once by the same reviewer, and only that one tells the customer's live
  feed); when no answer comes it says the result is unknown and how to check. A
  challenge status change without a note keeps the reviewer note already
  written; a blank note is refused, so a note cannot be cleared
  ([#213](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/213)).
- Traces and evaluation results record which version of the answer checks ran
  ([#68](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/68)).
- For operators: a graceful stop on `SIGTERM` (the signal a platform sends before
  stopping a container), images tagged with their git commit and stamped with
  `EUNOMIA_RELEASE`, production-ready image settings and a rollback runbook (a
  step-by-step guide to putting the previous release back)
  ([#105](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/105),
  [#107](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/107),
  [#110](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/110),
  [#111](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/111)).
- For contributors: checks on every pull request (a compatibility check of the
  partner API against the frozen v1 specification, a secret scan, a dependency audit
  and a software bill of materials, which lists every package shipped), an offline
  load script and a database fault script, and the Node.js and pnpm versions written
  down in `.nvmrc` and `engines`
  ([#23](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/23),
  [#104](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/104),
  [#108](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/108),
  [#115](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/115),
  [#120](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/120),
  [#154](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/154),
  [#167](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/167)).
- A runnable partner example, [`examples/partner-chat`](examples/partner-chat/README.md):
  one chat call through `@eunomia/client`, the reply's trace id, and waiting for
  `Retry-After` (`retryAfterSeconds`; 1 s when missing, 30 s at most) on "try again
  later" answers. `pnpm test` runs it against the real API
  ([#188](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/188)).
- For contributors: a clean-install check, `pnpm clean-install:check`, run on every pull
  request: from a fresh checkout it installs with `--frozen-lockfile`, builds, starts
  the API on a throwaway database, makes a platform key and a customer grant, and runs
  the partner example against it ([#201](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/201)).
- For contributors: the Scenario Player's two contracts, written down before it moves
  out of Eunomia: `@eunomia/scenario-contract` (types only, used by nothing yet) and
  [`docs/scenario-player-contract.md`](docs/scenario-player-contract.md), which explains
  the turn contract, how Eunomia's partner API will meet it, and the pinned
  OpenTelemetry GenAI conventions (v1.41.0) a telemetry view reads. The layer boundary
  check now also records every import from the Scenario Player's files into the rest
  of Eunomia (`scripts/scenario-player-baseline.json`, 27 file pairs today). It fails on
  a new import, and also on a recorded one that has gone: whoever removes such an
  import deletes its entry from the baseline in the same pull request, so the list
  only shrinks.
- A partner API reference page, [`docs/public-api-reference.md`](docs/public-api-reference.md):
  every `/public/v1` route with its key scope, its request and response fields
  explained in plain words, an example call and reply, and the error catalogue
  (every error code, every error reply the routes send, and the catalogue's
  turn failures). It is generated from the API's code by
  `pnpm --filter @eunomia/api public-api-reference`, and a test and a step of
  "Eunomia checks" fail when it is out of date. The specification
  (`docs/public-api.openapi.json`) now carries those field explanations too, as
  `description`; no field, type or route changed.

### Changed

- Another customer's approval or challenge now reads as missing: `GET /v1/approvals/:approvalId`
  and `GET /v1/challenges/:challengeId` answer 404 ("not found") with the same body as an
  id that does not exist, instead of 403 ("forbidden", which told the caller the record
  exists). The customer's own records and a reviewer's access are unchanged. (E03,
  [doc 24](docs/industrialisation/24-e03-tenant-isolation-inventory.md), gap G7, section 4, item 3)

- The chat page's developer view no longer draws the Installation panel, the Policy
  Studio, the Settings panel or the partner and key list: it links to `/admin`
  instead. Its telemetry (turn progress, live events, trace export, Langfuse links)
  and the customer record stay. The Policy Studio's R9 line now counts 22 routes
  that exist only while developer tools are on, and names the staff page's six
  routes that are served with developer tools on or off. (E09, [doc 23](docs/industrialisation/23-e09-admin-portal-inventory.md), section 3, item 9) ([#208](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/208))

- Eunomia is now proprietary to iCode.net Limited (owner decision, 20 Dec 2026):
  a `LICENSE` file in `eunomia/` (all rights reserved; use needs a written
  agreement) and `"license": "UNLICENSED"`, npm's value for a package offered
  under no licence, in every `package.json`. Every package stays private
  ([#199](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/199)).
- The web app now runs on Next.js 16 (was 15), the framework that serves the chat
  page and its `/api/*` routes. Nothing changes for people using it. For people who
  run or build it: Next.js 16 needs Node.js 20.9 or later (the images and CI use
  Node.js 22); `next dev` and `next build` now use Turbopack (Next.js's own
  bundler) by default; `next dev` now writes to a `dev` folder inside the output
  folder (`apps/web/.next/dev`), so a development server and a build can run side
  by side. The web app stays on React 18 for now: Next.js 16 still accepts it but
  prints a warning that version 17 will need React 19, which will be its own
  change. The workspace no longer forces a newer `postcss` (a CSS tool Next.js
  uses), because Next.js 16 ships a version without the known advisories
  ([#183](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/183)).
- The API refuses to start if a signed-in route has no sign-in or role check, or a
  role rule names an action it does not know; role rules live in one place
  ([#21](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/21),
  [#36](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/36),
  [#92](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/92)).
- The web app's browser no longer calls the API directly: everyday calls, the live
  updates and developer tools go through the web app's own server
  ([#38](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/38),
  [#39](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/39),
  [#40](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/40)).
- One customer may now be granted to several partners; each partner still sees only
  its own conversations and write requests
  ([#62](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/62)).
- Tool calls have a time limit, built-in tools refuse input fields they do not
  expect, and domain packs (an installation's own rules and tools) are checked when
  they load ([#84](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/84),
  [#90](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/90),
  [#94](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/94)).
- A turn no longer waits without limit for its trace to be written, and trace writes
  need fewer database round trips
  ([#123](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/123),
  [#126](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/126)).
- The live-event stream in the developer view has limits per customer, per server
  and on age, and drops a reader that falls too far behind
  ([#125](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/125)).
- `/ready` checks each store where it really lives and never shows raw error text
  ([#20](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/20),
  [#22](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/22)).
- Dataset plays in the evaluations view answer at once and report their progress
  ([#46](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/46)).

### Fixed

- **The isolation inventory test missed two kinds of new table.** A `create table`
  whose name had a written-out part before a variable (`tenant_${name}`) was neither
  read nor refused, and `create table <name> as select ...` (a table made from a
  query) was not found; both are now caught, the first by failing the test. A table
  or file named like something every JavaScript object inherits, such as
  `constructor`, was taken as already listed; only the list's own entries count now.
  Two self-checks prove both on sample text. Nothing the API does changes (E03,
  [doc 24](docs/industrialisation/24-e03-tenant-isolation-inventory.md), section 4,
  item 2) ([#253](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/253)).
- **Web server: no-cache header on the five routes that build their own answers**
  ([#246](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/246)).
  `/api/challenges` (GET and POST), `/api/approvals/:approvalId`,
  `/api/traces/:traceId`, `/api/chat` (the chat reply) and `/api/realtime/stream`
  (the customer's live event stream) now set `Cache-Control: private, no-store` (the
  header that tells browsers and shared caches not to keep a copy) on every answer
  they pass back from the API, as the routes that use the shared pass-through already
  did, because each holds one person's data. The stream sends
  `private, no-store, no-transform` instead of `no-cache, no-transform`; `no-transform`
  stops proxies changing or holding back the events. So every answer the web server
  passes back from the API now carries it. The web server's own 400 (bad request),
  413 (request too large) and 502 (API unreachable) answers hold no personal data and
  are unchanged. Doc 23's quotes of the first wording of the 409 (conflict: the page
  was opened by someone else) message are marked "(since reworded)", and the first
  409 here and in doc 23 now says what it means.
- **Staff page and approvals: follow-ups from the reviews of [#235](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/235),
  [#237](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/237) and [#238](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/238)**
  ([#239](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/239),
  [#240](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/240)). On `/admin`,
  a session check that ran out of time is cancelled and its late answer is dropped, as
  is any session read overtaken by a newer one, so neither can overwrite newer state. A
  decision stopped before sending because the session changed now shows its message
  above the staff panels, like the 409 message, and now ends with the same two-case
  wording as the 409 messages
  ([#243](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/243), item 1).
  With sign-in on, the staff check's answer names who it checked (the
  `x-eunomia-checked-as` header, set by the web
  server's `/api/dev/policy` pass-through only), and the page keeps the answer under
  that person; the API is unchanged. Every answer the web server passes back from the
  API, the staff check included, now carries `Cache-Control: private, no-store` (the
  header that tells browsers and shared caches not to keep a copy), so no browser or
  shared cache keeps it (#243, item 2; the five routes that build their own answers,
  the chat reply and the live stream among them, were added under #246 above). The
  409 messages now say what to do whether or not the new person is a reviewer, and
  the message for a browser that cannot prepare the request is plainer. Two tests that could fail at random now use fixed times and
  compare counts. The upgrade notes say to reload open chat and staff pages, and that a
  reload does not bring back a waiting approval's outcome; the runbook and doc 23 are
  reworded.
- **Staff page: follow-ups to the decision checks**
  ([#236](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/236)). With
  sign-in on, a decision from the reviewer queue on `/admin` now has its session's
  expiry checked and renewed before the check of who opened it, so a session that has
  ended and cannot be renewed gets 401 rather than 409 or 400; nothing is passed to the
  API in any of these cases. With sign-in off, the `x-eunomia-opened-by` header now
  carries a SHA-256 hash of the token (`token-sha256:<hex>`), not the token itself, and
  the web server compares hashes; with sign-in off this check confirms only that the
  token and the header agree. After a 409 the page reads the session again at once and
  follows the new person, and the message is shown above the staff panels, where that
  change does not hide it. With sign-in off the 409 says "The token changed before this
  was sent. Nothing was sent; choose again." (since reworded: see the #239 and #240
  entry above). The test counts in doc 23, item 5, are
  brought up to date.
- **Approvals: follow-ups from the security review of the claim id change** (issue
  [#234](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/234)).
  `GET /v1/approvals/:approvalId` and `POST /v1/approvals/:approvalId/decision` no
  longer send the internal claim fields `executionClaimId` and `executionStartedAt`;
  the stored record keeps them. No route accepts a claim id, so this changes no
  behaviour. A new partial index, `approvals_executing` (only the `executing` rows), is
  created with `create index if not exists` when a server starts, so the stuck count
  every server runs every 5 minutes no longer scans the whole `approvals` table; older
  versions run unchanged alongside it. The
  [runbook](docs/runbooks/approval-stuck-executing.md) now lists the fourth log line
  ("…no longer holds this server's claim"), and its query, like the warning, includes
  `executing` requests that have no claim time.
- **Staff page: a decision is sent only for the reviewer who opened it, and a new
  person is checked before they see the staff panels**
  ([#227](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/227),
  [#231](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/231), items 1 to 3).
  Each decision from the reviewer queue on `/admin` now says who opened it (in the
  `x-eunomia-opened-by` header), and the web server compares that with the person
  signed in behind the request before passing it on. If they differ it answers 409 and
  sends nothing, and the page says "Another person signed in before this was sent.
  Nothing was sent; choose again." (since reworded: see the #239 and #240 entry above).
  This check stays in the web server: the header is not
  passed to the API. The session check the page makes just before sending now gives up
  after 5 seconds; the decision is then treated as not sent, and the reviewer can confirm
  or cancel again. The staff check's answer is now kept for the person it was made for,
  not for the fixed word the page sends with sign-in on, so after another person signs
  in on the same browser the page waits for that person's own check before it draws any
  staff panel. The "could not check who is signed in" message now puts the button label
  in quotation marks ("Yes, send it").
- **Approvals: follow-ups from the reviews of the run-once change** (issues
  [#230](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/230) and
  [#231](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/231)). The
  customer's live feed no longer gets two lines when another call finishes the run of
  a request: the call that finished it sends the one line. The feed is described as
  best effort across servers, since the event bus reaches only the same server. A
  claim now carries a random claim id (`executionClaimId`), and the result is written
  only while the request still holds it; records without one still read as before.
  A recorded run logs one line with the approval id, action type and outcome (no
  customer data). Every API server logs a warning at start and every 5 minutes while
  any request has been `executing` for more than 10 minutes; it changes nothing. The
  reviewer queue now shares the approval service's store object. The
  [runbook](docs/runbooks/approval-stuck-executing.md) says what to tell the customer
  when it is unknown whether an action ran, and notes that a partly run action is
  recorded as `failed`. The upgrade guide asks for open chat pages to be reloaded.

- **Approvals: an approved action runs once, even with several API servers.** Before,
  each server ran the action and only then wrote the result, so two servers sharing
  one database that both saw an approved request could both run it. Now a server first
  claims the request with one conditional write (status `approved` to the new status
  `executing`, with the time in `executionStartedAt`); only the server whose claim was
  written runs the action, and it then records `executed` or `failed`. The record file
  store (used without a database) behaves the same way within one process. If a server
  stops after claiming, the request stays `executing` and is never run again by itself:
  [`docs/runbooks/approval-stuck-executing.md`](docs/runbooks/approval-stuck-executing.md)
  says how to find it and what to check. No table change: the status column is plain
  text. A decision call is now credited from whether its own write applied (for an
  expiry too), not from timestamps, so two servers can no longer both credit the same
  reviewer's decision; and a retry that finishes a run after a store failure still
  tells the customer's live feed once, while a repeated decision tells nothing. The
  web chat keeps watching an `executing` request, and the reviewer queue says what it
  means. Changes to the owner-reviewed approval files, approved by the owner on
  24 December 2026. (E09, [doc 23](docs/industrialisation/23-e09-admin-portal-inventory.md), section 3, item 5)

- The staff page `/admin`, after the review of
  [#225](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/225): a decision
  waiting for confirmation in the reviewer queue is dropped, not sent, if someone else
  signs in or the person signs out before "Yes, send it"; when no answer comes, the
  message says a request missing from the list may have been decided or may have
  expired; a challenge's trace id says whom to give it to, not the Observability pane
  `/admin` does not have; with sign-in off, a refused customer token offers "Change
  token"; and a failed request for the session shows an error with "Retry" instead of
  the token form. (E09, [doc 23](docs/industrialisation/23-e09-admin-portal-inventory.md), section 3, item 5)

- The chat no longer logs "Encountered two children with the same key" when the
  assistant answers "What can you do?": that answer has one "Can" row (and one
  "Won't" row) per item, so each row's key now includes its position. A test now
  keeps it so, for tables with repeated labels too, and it draws the answer card
  itself with repeated "Can", "Won't", holdings and account labels (issue
  [#205](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/205)).
- In the developer view, the "Partners and keys" and Settings panels no longer
  keep one reviewer's data on screen after the Bearer token in the page is changed
  or cleared: the data is shown only for the token that read it, and cleared with
  the token. Closing either panel while it reads no longer leaves "reading…" on
  for good ([#204](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/204)).
- The clean-install check (`pnpm clean-install:check`) now stops a command it is
  running (install, build, `platform-key`, the example) with everything that
  command started, and waits for it, when it is stopped with Ctrl+C or SIGTERM,
  before it removes the fresh checkout. It says "passed" only after everything is
  stopped, and a teardown failure now fails the run (exit 1) with what was left. A
  throwaway database that does not stop keeps its folder and process id file
  instead of having it deleted, in the load and fault scripts too
  ([#204](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/204)).
- The clean-install check (and the upgrade check, which runs commands the same
  way) now sends SIGKILL, the signal a program cannot ignore, to a command's
  process group (the command and everything it started) as soon as the command
  exits, whether it finished or was stopped, so a program it started cannot
  outlive it, even one that ignores SIGTERM (the polite "please stop" signal). At
  the end-of-run teardown that extra SIGKILL now goes only to the commands the
  teardown itself stopped. After a Ctrl+C it no longer also prints "Clean-install check failed:
  pnpm build failed (SIGTERM)" for the command it stopped on purpose. When a
  throwaway database cannot be stopped and the script runs as root, the stop
  command it suggests now starts with `runuser -u postgres --`, as PostgreSQL will
  not run as root (issue
  [#205](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/205)).
- `LICENSE` now says exactly what the SBOM covers: the packages needed at run time
  only, with their licences where the package records one
  ([#204](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/204)).
- Every partner API error reply now carries a trace id to quote to support: the 400,
  401, 403, 404, 409, 500 and 503 replies and the key's own 429 ("too many requests"
  for the key) that had none now get a random id for that one request, kept only in
  the server's log. The 503 "Keys cannot be checked right now."
  now sends `Retry-After: 5` like the other 503s, and the client's error gives the
  `Retry-After` wait as `retryAfterSeconds` (issue
  [#185](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/185), [#187](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/187)).
- A partner's key could read, reassign, finish or add messages to another partner's
  conversation if it knew the id; could act for another partner's customer; and
  could read or confirm another partner's write request. Each now gets the same
  `404` answer as an id that does not exist
  ([#48](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/48),
  [#58](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/58),
  [#62](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/62)).
- Traces and logs hide every field that looks like a credential (a password, key or
  token) ([#81](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/81),
  [#101](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/101)).
- Two API servers on one database no longer race when they first create tables
  ([#33](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/33)).
- Verifying the PostgreSQL policy audit log catches a changed column, not only a
  changed record ([#25](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/25),
  [#26](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/26)).
- Stopping the API can no longer hang on the presence lock (the lock that marks which
  server is serving a conversation)
  ([#59](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/59)).
- The key tool shows customer ids in quotes and reveals invisible characters in them
  ([#65](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/65),
  [#69](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/69)).
