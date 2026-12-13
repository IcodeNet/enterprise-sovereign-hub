# E00 baseline gates and audit answers

Date: 9 December 2026. Commit checked: [`12a5548`](https://github.com/IcodeNet/enterprise-sovereign-hub/commit/12a5548b585acdd085c28663b2ef72e5780e7d3f), the head of branch `industrialisation/eunomia` ("docs(eunomia): record verified E00 CI and architecture checkpoint"). Code files at this commit are the same as on `main`.

This document records what the free checks did when they were run, and answers the two audit questions that [11-execution-checkpoint.md](11-execution-checkpoint.md) leaves open. It is the evidence for E00 (the audit and baseline workstream) and the starting point for Wave 1, the first delivery wave in [05-implementation-plan.md](05-implementation-plan.md): E02 enterprise authentication ([issue #3](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/3)) and E08 persistent storage and audit integrity ([issue #9](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/9)), with E07 evaluation and E10 deployment running alongside.

"Free" here means no paid model calls and no paid evaluation runs. The workspace had no model API key set, so nothing could call a paid model.

## 1. Where the checks ran

| Item | Value |
|------|-------|
| Machine | A Linux cloud workspace (not GitHub Actions) |
| Node.js | 22.23.5 |
| Package manager | pnpm 11.13.1, the version pinned in `eunomia/package.json` (`packageManager`) |
| Folder | `eunomia/` (the commands below run from there) |
| PostgreSQL | 16.15, local, for the database tests only. The project's own setup uses PostgreSQL 17 in Docker; the Docker image could not be downloaded here, so a local PostgreSQL 16 stood in (section 3). |

## 2. Results

| Check | Command | Result | Time |
|-------|---------|--------|------|
| Install with the lockfile unchanged | `pnpm install --frozen-lockfile` | Passed | 7 s |
| Lint (code style and error rules, oxlint) | `pnpm lint` | Passed, no findings | 1 s |
| Type check (TypeScript compiler, no output files) | `pnpm typecheck` | Passed | 21 s |
| Format check (oxfmt) | `pnpm format:check` | Passed, 627 files | under 1 s |
| Build | `pnpm build` | Passed | 34 s |
| Unit and integration tests | `pnpm test` | Passed: 1,205 tests, 1,189 passed, 0 failed, 16 skipped | 98 s |
| Eval readiness probe | `pnpm eval:preflight` | Passed | 1 s |
| Offline evaluation | `pnpm eval:run` | Passed: 8 of 8 cases, 0 model calls | 2 s |
| Full eval gate | `pnpm eval:gate` | Passed: all five checks, release decision "proceed" | 3 s |
| Browser tests (Playwright, Chromium) | `pnpm e2e:playwright` | Passed: 55 of 55 | 2 min 39 s |
| .NET end-to-end solution | `dotnet build` and `dotnet test` on `e2e/Eunomia.E2E.sln` | **Not run here**: the .NET 10 SDK is not installed and its download is blocked in this workspace | — |
| Container builds | `docker build` for `apps/api/Dockerfile` and `apps/web/Dockerfile` | **Not run here**: the base image `node:22-alpine` cannot be downloaded from Docker Hub in this workspace | — |

Tests per package (from `pnpm test`):

| Package | Tests | Passed | Skipped |
|---------|------:|-------:|--------:|
| `apps/api` | 689 | 673 | 16 |
| `apps/web` | 167 | 167 | 0 |
| `packages/evals` | 238 | 238 | 0 |
| `packages/tools` | 36 | 36 | 0 |
| `packages/knowledge` | 24 | 24 | 0 |
| `packages/pipeline` | 21 | 21 | 0 |
| `packages/design-tokens` | 9 | 9 | 0 |
| `packages/savings-engine` | 7 | 7 | 0 |
| Workspace scripts (`scripts/*.test.mjs`) | 14 | 14 | 0 |

The .NET and container checks are part of the `verify-eunomia` job in `.github/workflows/ci.yml` (lines 111–153). They need a GitHub-hosted runner, which has both tools. That job starts only by hand, and no run of it exists for a commit that contains `eunomia/`.

## 3. Findings from the run

### 3.1 One API test file never runs

`apps/api/package.json` line 20 runs the tests with:

```
NODE_ENV=test node --import tsx --test src/*.test.ts src/**/*.test.ts
```

pnpm runs this through `sh`, which has no `**` (any depth) pattern. `sh` reads `src/**/*.test.ts` as `src/*/*.test.ts`: test files exactly one folder down. Because that pattern finds files, `sh` passes the list to Node, and Node never sees the pattern itself.

- Test files in `apps/api/src`: 126. Files the command runs: 125.
- The one left out: `src/domain/routers/councils.test.ts`, two folders down. Run on its own, its 4 tests pass.
- The other packages are not affected. Their pattern matches nothing at one folder down, so `sh` passes the pattern unchanged and Node expands `**` itself. Checked per package by expanding each pattern under `sh` (no matches in every case) and comparing with the test files on disk.

Fix: quote the patterns (`'src/**/*.test.ts'`), so Node expands them. A test should compare the number of test files on disk with the number the command runs, so no file can drop out unnoticed.

### 3.2 The database tests pass, but turning them on breaks two other tests

The 16 skipped tests are the PostgreSQL tests. They skip unless `EUNOMIA_DATABASE_URL` (the database address) is set. With a local PostgreSQL 16 and that setting:

- all 16 database tests pass;
- 2 other tests fail, because they assume the setting is absent:
  - `src/routes/public-api.test.ts`, "no stores, no public API: the routes do not exist": expected 404 (route not found), got 401 (not signed in), because with a database the public API routes exist;
  - `src/shared/dependency-probes.test.ts`, "/ready checks the account data for real and lists the optional dependencies": expected "not configured", got "ok".

So no single run can pass every test with the database tests included. Those two tests need to clear the setting for themselves. This belongs to E08 (persistent storage and audit integrity, [issue #9](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/9)).

### 3.3 The container and .NET checks have no evidence

Neither has run on any commit that contains Eunomia, here or on GitHub. Until a free workflow runs `verify-eunomia`'s steps on pull requests, pull requests can only carry local evidence for the checks in section 2.

## 4. Answer 1: does the evaluation run offline?

**Yes.** `pnpm eval:gate` needs no model, no network service and no key.

Evidence:

- The gate runs five modules in turn (`packages/evals/src/full-gate-runner.ts` lines 19–40; module list in `full-gate-decision.ts` lines 58–65): preflight, offline, review-queue routing, online, and online-events hygiene.
- **Offline** forces the rule-based classifier for every case (`packages/evals/src/suite.ts` line 73, `withRuleClassifier`, defined in `classifier-env-override.ts` lines 22–27, which sets `EUNOMIA_PRIMARY_CLASSIFIER=rule`). A case **fails** if the model was tried at all (`suite.ts` line 101: "expected deterministic eval classifier mode (no primary model attempt)"). In this run, 0 of 7 classified cases tried the model.
- **Preflight** checks the product catalogue and FAQ files on disk (`preflight-probe.ts` lines 32–76). It probes a local Ollama server (a program that runs open models on the same machine) only if `EUNOMIA_OLLAMA_BASE_URL` is set (`preflight-environment.ts` lines 25–28), and it was not.
- **Online** does not call anything online. It reads a local events file (`./data/online-eval-events.jsonl`, written by the offline runs) and the policy audit log (`online-drift-monitor.ts` lines 54–65). "Online" means "signals from live use", not "uses the network".

Limits to keep in mind:

- The offline set is 8 cases (2 each for retrieval, answers, tool use and traces). It shows the gate works without a model. It is not a measure of answer quality.
- On a fresh checkout the online check reads only the events the offline run has just written, so it passes on very little data. Its thresholds start to mean something once real usage events exist.
- Runs write logs under `packages/evals/data/` and `apps/api/data/`. Both folders are ignored by git.
- The scripts that do call models (`eval:fscs-gate`, `eval:faq-answers`, `eval:adversarial`, `eval:routing`, and others in `packages/evals/package.json`) are not part of the gate. They need a budget before they run.

## 5. Answer 2: how are authenticated routes registered?

**Each route opts in.** There is no server-wide sign-in check. A route is protected only if its own definition names an authentication function in Fastify's `preHandler` option (a function Fastify runs before the route's handler).

Evidence:

- `apps/api/src/auth/auth.ts` lines 170–175 build one `authenticateRequest` function when the module loads, fixed to the token list from `EUNOMIA_AUTH_TOKENS_JSON` (a JSON list of bearer tokens with a customer id and a role each; the loader also accepts the alternative name `EUNOMIA_DEMO_TOKENS`, `auth.ts` lines 55–58). `authenticateRealtimeRequest` is the same function.
- Each route file imports it and passes it per route, for example `routes/goal.ts` lines 36, 41 and 56: `{ preHandler: authenticateRequest }`. (Since E01 PR 6 those goal routes live in `goals/goal-routes.ts` and the server passes the same function in; see [doc 13](13-e01-extraction-plan.md).)
- The one server-wide request hook (`server.ts` lines 615–630) handles planned maintenance only. It does not check who is calling.

Inventory of the 48 routes the API serves (a scan of every route definition in `apps/api/src`, test files excluded):

| How the route checks the caller | Routes | Where |
|---------------------------------|-------:|-------|
| Bearer token, `authenticateRequest` | 35 | approvals, challenges, chat, models, goal, feedback, profiles, traces, writes, and the 18 `/v1/dev/*` routes |
| Bearer token, `authenticateRealtimeRequest` (same function) | 1 | `GET /v1/realtime/stream` (`routes/realtime.ts` line 13) |
| Platform key with an expiry, revocation and scope (`platformAuthenticator`) | 7 | the public API under `/public/v1` (`routes/public-api.ts` lines 136 and 175; prefix at line 530) |
| A signature checked inside the handler | 2 | `POST /v1/alerts/langfuse` (alerts from Langfuse, the tracing and evaluation service; checked with an HMAC signature, a code made from the message and a shared secret, `routes/alerts.ts` lines 34–48); `POST /v1/inbound/:channel` (channel id, signature and timestamp, `routes/inbound.ts` lines 247 onward) |
| No check: public by design | 3 | `GET /health` and `GET /ready` (`server.ts` lines 812 and 847); `GET /v1/installation` (branding and settings, `routes/installation.ts` line 20) |

How roles are checked: there is no role check in the shared function. Three route files check the role inside the handler: `routes/approval.ts` lines 47 and 98, `routes/challenge.ts` lines 111 and 123, and `routes/writes.ts` line 24. The `/v1/dev/*` routes check no role: any valid token can use them while developer tools are on. Developer tools are off in production unless `EUNOMIA_DEV_TOOLS` is set to `on` (`shared/dev-tools.ts`).

What this means for E02 (enterprise authentication and authorisation, [issue #3](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/3)):

- An OIDC adapter (OpenID Connect, the standard sign-in protocol of enterprise identity providers) implements the existing `IdentityResolver` interface (`auth.ts` lines 16–18: one method that turns a token into a user, or refuses it). `authenticateRequest` then has to be built from configuration, not fixed at module load. Status (9 Dec 2026): the OIDC adapter exists (`auth/oidc-identity-resolver.ts`, PR #30), and since PR #31 the sign-in method is chosen once at start-up from the environment (`identityResolverFromEnv` in `auth/auth.ts`): OIDC when configured, otherwise the token list, with the published demo tokens refused in production.
- A route added without `preHandler` is public. The safer shape is a server-wide check that refuses by default, with an explicit list of the five public or signature-checked routes. A test should fail if a new route is neither authenticated nor on that list.
- Role rules live in three handlers. Policy-based authorisation (one set of written rules saying which role may do what, checked in one place) moves them out of the handlers. Status (9 Dec 2026): done in `apps/api/src/auth/permissions.ts`; the approval, challenge and write routes and the trace and challenge services call it instead of checking roles themselves.

## 6. What is still open

| Item | Needs |
|------|-------|
| .NET end-to-end tests and the two container builds | A GitHub-hosted runner: a free workflow on pull requests that touch `eunomia/` |
| PostgreSQL 17 (the project's version) | The same workflow, with a PostgreSQL 17 service |
| CI evidence on the exact head of each pull request | The same workflow |

The answers on store selection, tenant scope and tool bindings are recorded on [issue #2](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/2) (E01, platform extraction and modularisation) and [issue #9](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/9) (E08, persistent storage and audit integrity), and are not repeated here.
