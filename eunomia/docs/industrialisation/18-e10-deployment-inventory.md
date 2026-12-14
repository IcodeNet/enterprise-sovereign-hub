# E10 inventory: how Eunomia is built, configured and checked for deployment today

Date: 14 December 2026. Branch `e10/deployment-inventory`, based on `industrialisation/eunomia` at [`45e9ed6`](https://github.com/IcodeNet/enterprise-sovereign-hub/commit/45e9ed64fcc4765d26abe2847135f0357795ed1e) ("fix(eunomia): E06 logger redaction uses the trace mask's rule (#82) (#101)").

This is the first step of E10, the workstream for production deployment and DevSecOps ([issue #11](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/11), "Production deployment and DevSecOps"). Its controls say "Audit existing code first", so this document only writes down what exists, runs free local checks, and lists the gaps against the issue's acceptance criteria. **It changes no code and no CI.** Nothing here created, changed or read a cloud resource, and no model was called.

Words used below:

- **DevSecOps**: building, checking and deploying software with security checks inside the same automated steps, rather than as a separate review at the end.
- **Image**: a packaged copy of an app and everything it needs to run, built from a **Dockerfile** (the recipe) and run as a **container**. **Compose file**: a file that starts several containers together on one machine (`docker compose up`).
- **CI** (continuous integration): the checks GitHub runs on every pull request or push, defined in `.github/workflows/*.yml`.
- **IaC** (infrastructure as code): the cloud resources (servers, databases, networks) described in files kept in git, so an environment can be created again exactly and every change is reviewed. Common forms are Bicep (Azure's own) and Terraform.
- **SBOM** (software bill of materials): the full list of every package, with its version (and its licence, where one is recorded), that an app ships. It lets anyone check later whether a newly announced weakness affects a release.
- **Advisory** or **CVE** (Common Vulnerabilities and Exposures): a published record of a known weakness in a package version. `pnpm audit` compares the installed versions with GitHub's advisory database and sorts what it finds by **severity**: low, moderate, high or critical.
- **Secret scan**: a search of the files for things that look like passwords, keys or tokens committed by mistake.
- **Rollback**: putting the previous working release back after a bad deployment.
- **Liveness** and **readiness**: two questions a hosting platform asks a running server. Liveness: is the process up (if not, restart it)? Readiness: can it serve requests safely right now (if not, send it no traffic)?
- **Migration**: a change to the database's tables (create a table, add a column) that a new release needs.

## 1. What exists today

### 1.1 Images and compose files

| What | Where | Notes |
|------|-------|-------|
| API image | [`apps/api/Dockerfile`](../../apps/api/Dockerfile) | Base `node:22-alpine` (Node.js 22 on Alpine Linux), by tag, not by a fixed digest (the content fingerprint of one exact image), so the base can change under the same tag. Installs the API and the workspace packages it imports with `pnpm install --frozen-lockfile --filter @eunomia/api...` (the lockfile must match exactly). Development packages are installed too: the API runs its TypeScript directly through `tsx` (a devDependency), not from a compiled build. Since item 6 (section 4) the image starts it with `node --import tsx` directly, not `pnpm start`, so Node is the container's first process and receives the stop signal itself. Copies `domains/` and `clients/` (the installation layers read at start-up) and the old-name check in `scripts/`. Listens on port 8787. No `USER` line, so it runs as root inside the container. No `HEALTHCHECK` line. Does not set `NODE_ENV`. |
| Web image | [`apps/web/Dockerfile`](../../apps/web/Dockerfile) | Same base. Installs the whole workspace (no filter), builds the Next.js app (`pnpm --filter @eunomia/web build`), runs `next start` on port 3000 (with `node` directly since item 6, not `pnpm start`). Single stage, so build tools stay in the image. Runs as root. No `HEALTHCHECK`. |
| What the images leave out | [`.dockerignore`](../../.dockerignore) | `node_modules`, `.next`, `.git`, every `.env` and `.env.*` except `.env.example` ("Secrets never go into an image"), and the developer view's labels and experiments under `clients/*/`. |
| Local two-container run | [`docker-compose.yml`](../../docker-compose.yml) | `api` and `web`, built from the two Dockerfiles. Sets the **published demo sign-in tokens** (`EUNOMIA_AUTH_TOKENS_JSON`, from [`auth/demo-tokens.ts`](../../apps/api/src/auth/demo-tokens.ts)) and does not set `NODE_ENV=production`, on purpose: production refuses those tokens (section 1.3). Health checks: the API's `/health`, the web's `/chat`; `web` waits for a healthy `api`. README section "Containerized run". |
| Local PostgreSQL | [`postgres/docker-compose.yml`](../../postgres/docker-compose.yml) | PostgreSQL 17, bound to 127.0.0.1 only, with a development password written in the file ("Local only"). |
| Local Langfuse (tracing) | [`langfuse/docker-compose.yml`](../../langfuse/docker-compose.yml) | Langfuse's own stack (its web app, worker, PostgreSQL, ClickHouse, Redis, MinIO). Its defaults are marked `# CHANGEME` by Langfuse; most ports are bound to 127.0.0.1. For development only. |
| Repository root compose | [`docker-compose.yml`](../../../docker-compose.yml) at the repository root (outside `eunomia/`) | Belongs to the course lessons, not to Eunomia. |

### 1.2 CI workflows

| Workflow | Runs when | What it does for deployment |
|----------|-----------|-----------------------------|
| [`eunomia-pr.yml`](../../../.github/workflows/eunomia-pr.yml) ("Eunomia checks") | Every pull request that touches `eunomia/`, every push to `industrialisation/eunomia`, or by hand | Free: GitHub's standard runner, no repository secrets, model keys set empty. Type-check, lint, format check, layer boundary check, build, tests (with a PostgreSQL 17 service), gate-manifest check, answer-check baseline, offline evaluation gate, Playwright browser tests, the .NET end-to-end solution, and **both Docker builds** (tagged `eunomia-api:ci` and `eunomia-web:ci`; the images are built and thrown away, never pushed or scanned). Token permissions limited to `contents: read`. **No dependency audit, no SBOM, no secret scan, no image scan.** (Since items 1 and 2 of section 4 landed, section 4.1: a dependency audit with a reviewed allowlist, and a CycloneDX SBOM kept as a run artefact. Since item 3, section 4.2: a secret scan of the tracked files with a reviewed ignore list. Still no image scan.) |
| [`ci.yml`](../../../.github/workflows/ci.yml) ("Portfolio Test Harness") | By hand only (budget) | Its `verify-eunomia` job repeats the same Eunomia checks and Docker builds. No `permissions` block, so the token gets the repository's default permissions. |
| [`ai-eval-gate.yml`](../../../.github/workflows/ai-eval-gate.yml) | By hand only | Paid model evaluations for the course apps; not a Eunomia gate ([11-execution-checkpoint.md](11-execution-checkpoint.md)). No `permissions` block. |
| [`publish-book.yml`](../../../.github/workflows/publish-book.yml) | Push to `main` touching `book/` | Publishes the course book to GitHub Pages. The only workflow that deploys anything; not Eunomia. |

Every workflow pins its GitHub Actions by version tag (for example `actions/checkout@v4`), not by commit. There is no Dependabot configuration (GitHub's automatic dependency-update pull requests). No workflow builds a release, pushes an image or deploys Eunomia.

### 1.3 How settings and secrets reach the apps

All settings are **environment variables**, read at start-up (a few, such as the invites file, are re-read on each check: `FileInviteSource` in `apps/api/src/spend/spend-guard.ts` reads the file every time, so revoking a code takes effect at once). Nothing reads a secret store directly.

- **Examples, no values**: [`.env.example`](../../.env.example) (model providers, spend guard, alerts, tracing), [`apps/api/.env.example`](../../apps/api/.env.example) (sign-in, allowed web origins, database, installation, channel signing), [`apps/web/.env.example`](../../apps/web/.env.example) (where the API is, organisation sign-in for the web app, the session cookie secret and its rotation). Real `.env` files are git-ignored ([`.gitignore`](../../.gitignore)) and kept out of images (`.dockerignore`).
- **Old names refused**: [`scripts/legacy-env-guard.mjs`](../../scripts/legacy-env-guard.mjs) stops the API (preloaded by `pnpm start` and by the image's start command) and the web build (from [`next.config.mjs`](../../apps/web/next.config.mjs)) if a setting still uses the project's old `JEVES_` names.
- **Platform signing secrets**: `clients/<installation>/tools.json` holds only the secret's **name**; the value comes from the environment and is never logged or traced ([17-e06-gateway-inventory.md](17-e06-gateway-inventory.md), section 3).

**What refuses to start when `NODE_ENV=production`** (each stops the server at start-up with a message naming the fix: most throw an error; the records server calls `process.exit(1)`):

| Check | Where | Way out on purpose |
|-------|-------|--------------------|
| No database: approvals, traces and the policy audit log would sit in local files | `assertDurableStorageForProduction` in [`server.ts`](../../apps/api/src/server.ts) | `EUNOMIA_ALLOW_FILE_STORES=on` |
| The sign-in token list contains a demo token published in this repository | `assertNoPublishedDemoTokensInProduction` in [`auth/auth.ts`](../../apps/api/src/auth/auth.ts) | `EUNOMIA_ALLOW_DEMO_SIGN_IN=on` (logs a warning) |
| Organisation sign-in keys fetched over plain HTTP | [`auth/oidc-identity-resolver.ts`](../../apps/api/src/auth/oidc-identity-resolver.ts) | none |
| Local development tool hosts mapped (`EUNOMIA_TOOLS_LOCAL_HOSTS`) | [`platform/tool-bindings.ts`](../../apps/api/src/platform/tool-bindings.ts) | none |
| The development records server started | [`scripts/records-server.ts`](../../apps/api/src/scripts/records-server.ts) | none |

In production the spend guard also invites nobody to paid models unless `EUNOMIA_INVITES_PATH` names an invites file ([`spend/spend-config.ts`](../../apps/api/src/spend/spend-config.ts)). Outside tests the API needs `EUNOMIA_ALLOWED_ORIGINS` (the web addresses allowed to call it) and fails closed on a malformed sign-in setting (README, "Auth").

**The developer-tools switch.** On the API, [`shared/dev-tools.ts`](../../apps/api/src/shared/dev-tools.ts): on outside production, off in production, unless `EUNOMIA_DEV_TOOLS` is `on` or `off`. When off, the trace, live-event and model-list routes do not exist and replies leave out developer-only fields. On the web, [`app/chat/model/dev-tools.ts`](../../apps/web/app/chat/model/dev-tools.ts) applies the same rule with `NEXT_PUBLIC_EUNOMIA_DEV_TOOLS`, read **at build time** (Next.js writes `NEXT_PUBLIC_*` values into the built pages), so changing it needs a new web image.

**Important for any deployment:** every check above depends on `NODE_ENV=production` being set by whoever runs the container. Neither Dockerfile sets it for the API, so an API image started without it runs with production checks off and developer tools on. (`next build` and `next start` run the web app as production by themselves.)

### 1.4 Health and readiness

- **`GET /health`** (liveness) in [`server.ts`](../../apps/api/src/server.ts): answers `{"status":"ok"}` while the process runs. Used by the compose file's health check.
- **`GET /ready`** (readiness), same file, with [`shared/readiness.ts`](../../apps/api/src/shared/readiness.ts) and [`shared/dependency-probes.ts`](../../apps/api/src/shared/dependency-probes.ts): answers 503 (service unavailable) unless the policy audit store, the approval store and the trace store can be read (from PostgreSQL when configured, each result kept for 30 seconds, a failure for 5) and the account data answers; also 503 when the API server lock in PostgreSQL is lost. Optional services (Langfuse, OpenAI, Ollama, the review queue, the goal store, quality alerts) are listed as `dependencies` and can show "degraded" but never fail readiness. The answer is generic; the real error goes to the log only.
- The web app has no health route of its own; the compose file polls `/chat`.

### 1.5 Database migrations

There is no migration tool and no list of numbered migrations. Each PostgreSQL store creates its own tables at start-up with "create table if not exists" and, where a table gained a column, "alter table ... add column if not exists" (for example `partner_id` in [`platform/postgres-keys.ts`](../../apps/api/src/platform/postgres-keys.ts), [`platform/postgres-conversations.ts`](../../apps/api/src/platform/postgres-conversations.ts) and [`writes/postgres-write-repository.ts`](../../apps/api/src/writes/postgres-write-repository.ts)). [`shared/postgres-migrate.ts`](../../apps/api/src/shared/postgres-migrate.ts) runs each store's statements as one transaction behind a PostgreSQL advisory lock (a lock by agreed number), so two servers starting together do not collide. Changes so far only add tables and columns or relax a rule (`drop not null` in [`goals/postgres-goal-store.ts`](../../apps/api/src/goals/postgres-goal-store.ts)), so an older release can still run against the newer tables; nothing enforces that, and there are no "down" steps. The file-based policy audit log has its own one-off upgrade command, `pnpm --filter @eunomia/api policy-audit:migrate` ([`policy-audit/migrate.ts`](../../apps/api/src/policy-audit/migrate.ts)), which keeps a backup by default.

### 1.6 Logging and trace masking

The API logs with Fastify's built-in logger (pino), wrapped by `withLogRedaction` from [`trace/log-redaction.ts`](../../apps/api/src/trace/log-redaction.ts): any field whose name looks like a credential is written as `[redacted]`, at any depth, using the same name rule as the trace mask in [`trace/trace-mask.ts`](../../apps/api/src/trace/trace-mask.ts). Details and limits (values inside free text are not scanned) are in [17-e06-gateway-inventory.md](17-e06-gateway-inventory.md), section 5, item 4. `/ready` keeps database errors out of its public answer. Logs go to standard output; where they are kept is a deployment choice not yet made.

### 1.7 Release stamping

`EUNOMIA_RELEASE` (for example the git commit an image was built from) is written on every turn's trace as `release`, and reads `dev` when unset ([`trace/versions.ts`](../../apps/api/src/trace/versions.ts)). **Nothing sets it today:** neither Dockerfile takes it as a build argument, the compose file does not set it, and CI tags images `:ci`. So a trace from a container cannot be tied to a commit. (`EUNOMIA_RELEASE_DECISIONS_PATH` is a different setting: where the evaluation gate appends its release decision records.)

### 1.8 Deployment documents

- README, "Containerized run": `docker compose up --build`, local only.
- [`docs/plan.md`](../plan.md), "Cloud demo and denial of wallet (decided 2026-11-03)": two Azure Container Apps on the Consumption plan (pay only while a request is running), scale to zero, one copy at most, images on GitHub Container Registry, Langfuse Cloud's free plan, Azure budget alerts. [`docs/roadmap.md`](../roadmap.md) item 0b ("Deploy") is not done. That plan keeps counters in Azure Table Storage; since then every store moved to PostgreSQL, and production now refuses to start without a database (section 1.3), so the plan's storage line is out of date.
- [`docs/evals-operator-playbook.md`](../evals-operator-playbook.md): what to do when the evaluation gate or the online monitor recommends a freeze or rollback. README says "direct deploy rollback actuation" is not built.
- [10-release-readiness.md](10-release-readiness.md): the release gate (SBOM, deployment instructions, operator runbook, rollback verified, no unresolved high or critical findings); status "not release ready".
- No infrastructure-as-code files exist (no Bicep, Terraform or similar anywhere in the repository).

## 2. Free local evidence (14 December 2026)

All run in the worktree at the base commit above, after `pnpm install --frozen-lockfile` in `eunomia/` (pnpm 11.13.1).

### 2.1 Dependency audit

| Command | Packages checked | Low | Moderate | High | Critical |
|---------|------------------|-----|----------|------|----------|
| `pnpm audit --prod` (what the apps run with) | 247 (190 direct and indirect, 57 optional) | 0 | 0 | 0 | 0 |
| `pnpm audit` (development packages too) | 339 | 0 | 0 | 0 | 0 |

No high or critical item, so there is nothing to list by package or path. This result rests on two existing **overrides** in [`pnpm-workspace.yaml`](../../pnpm-workspace.yaml), which force fixed versions of packages pulled in by others, each with its reason written beside it: `postcss` (pinned by Next.js 15 at a version with two high advisories) and `fast-uri` (pulled in by Fastify's validator, with spoofing advisories). Both say to drop the override once the parent package ships the fix. There is no ignore list: no advisory is hidden. A clean result is true only for the day it was taken: advisories are published every day, which is why a CI step matters (section 4).

### 2.2 SBOM

pnpm 11 can write an SBOM itself, with no extra tool: `pnpm sbom --sbom-format cyclonedx --prod` writes a CycloneDX 1.7 document (CycloneDX is a standard SBOM format that scanners read).

| Scope | Command (in `eunomia/`) | Components |
|-------|-------------------------|------------|
| Whole workspace, runtime packages | `pnpm sbom --sbom-format cyclonedx --prod` | 247 |
| Whole workspace, development packages too | `pnpm sbom --sbom-format cyclonedx` | 339 |
| API only, runtime packages | `pnpm --filter @eunomia/api sbom --sbom-format cyclonedx --prod` | 89 |
| Web only, runtime packages | `pnpm --filter @eunomia/web sbom --sbom-format cyclonedx --prod` | 173 |

Licences in the runtime SBOM: 173 MIT, 29 Apache-2.0, 5 BSD-3-Clause, 5 ISC, one each of 0BSD (a public-domain-like licence with no conditions), CC-BY-4.0 (`caniuse-lite`, browser support data; a Creative Commons licence that only asks for credit) and LGPL-3.0-or-later (`@img/sharp-libvips-linux-x64`, the image library Next.js uses; a licence that lets closed software use the library as long as the library itself, if changed, stays open and can be swapped by the user), and 32 with none recorded (mostly the platform builds of `sharp` and Next.js's compiler for other operating systems, not installed here, so pnpm could not read their licence).

**Not committed.** The file is about 318 KB and **not deterministic**: two runs a few seconds apart gave the same 247 components but a new `serialNumber`, a new `timestamp` and a different component order. A committed copy would change on every run and say nothing about a release. It belongs to a build, as a CI artefact (section 4, item 1). It also lists packages, not the image's operating-system files (Alpine's own packages); an image SBOM needs an image scanner.

### 2.3 Docker builds

**Not run.** The Docker command-line tool is present and a local Docker engine could be started, but the base image `node:22-alpine` could not be fetched: this workspace's network settings refuse Docker Hub (`registry-1.docker.io`, HTTP 403, "forbidden"). The same limit was recorded in [12-e00-baseline-gates.md](12-e00-baseline-gates.md). Both builds do run in "Eunomia checks" on every pull request, so the latest run of that workflow on this branch is the evidence that they build.

### 2.4 Secret scan

Tool: [secretlint](https://github.com/secretlint/secretlint) 14.1.0 with its recommended rules, installed from npm into a separate folder (not added to the project). Scanned: every file tracked by git in the repository (1,217 tracked; 1,092 scanned, the rest skipped by secretlint as binary or ignored). **Not scanned: the git history**, so a secret committed and later removed would not show; gitleaks (which scans history) could not be fetched here, because the GitHub release lookup was refused in this session.

Findings, by file and type only (no values):

| File | Type | Assessment |
|------|------|------------|
| `.github/workflows/eunomia-pr.yml` | PostgreSQL connection string with a password | The throwaway password of CI's own PostgreSQL service, which exists only for the length of a run. Not a secret. |
| `eunomia/apps/api/.env.example` | same | A commented example pointing at the local development database on 127.0.0.1. Not a secret. |
| `eunomia/apps/api/src/errors/error-handler.test.ts` | same | A fake connection string a test throws to prove the error handler does not leak it. Not a secret. |
| `eunomia/apps/api/src/routes/dev-installation.test.ts` (2) | same | The local development database address, to test that the developer view hides the password. Not a secret. |

So **no real secret was found** in the tracked files. Known and deliberate, and not flagged by the tool: the demo sign-in tokens in `docker-compose.yml` and `apps/api/src/auth/demo-tokens.ts` (published on purpose and refused in production, section 1.3), and the development passwords in `postgres/docker-compose.yml` and Langfuse's `CHANGEME` defaults.

## 3. Gaps against issue #11

The issue's acceptance criteria: "Clean deployment and rollback evidenced; no unresolved high/critical findings." Its scope adds IaC, secret handling, SBOM and rollback.

| Area | Today | Gap |
|------|-------|-----|
| Clean deployment evidenced | Images build in CI; compose runs locally; health and readiness routes exist; production start-up checks exist. | No deployment target is built and no deployment has been made, so there is nothing to evidence. No image is pushed to a registry. The API image does not set `NODE_ENV=production`, runs as root, carries development packages, and does not pin its base image by digest. Graceful stop: done (item 6 in section 4). |
| Rollback evidenced | Database changes so far are additive, so an older image can run on newer tables; the evaluation playbook says when to recommend rollback. | No runbook (a written step-by-step procedure), no image tagged by commit to roll back to, `EUNOMIA_RELEASE` never set, no rule that a migration must stay compatible with the release before it, no rollback rehearsal. |
| No unresolved high or critical findings | `pnpm audit`: zero at every severity today, with two reasoned overrides. | Checked by hand only: nothing fails a pull request when a new high or critical advisory appears (closed by item 2 of section 4, see section 4.1: "Dependency audit" now fails it). Images (the Alpine base and its system packages) are not scanned at all. |
| IaC | None. | No description of any environment in code. The written plan targets Azure Container Apps; the issue says "Azure/private deployment". Which target comes first is an owner decision. |
| Secret handling | Environment variables only; examples without values; `.env` kept out of git and images; signing secrets by name; credential fields masked in logs and traces; production refuses published demo tokens. | No secret store named for a deployment (for example a cloud key vault), no rotation procedure except the web session secret's, no secret scan in CI, git history never scanned. (item 3 of section 4, see section 4.2: CI now scans every tracked file; the git history was scanned once by hand with gitleaks, not in CI.) |
| SBOM | Can be made locally with `pnpm sbom` (section 2.2). | Not produced by CI, not kept with a release, no image-level SBOM. (item 1 of section 4, see section 4.1: CI now writes it and keeps it with each run; not yet kept with a release, still no image-level SBOM.) |
| CI hygiene | "Eunomia checks" limits its token to read. | `ci.yml` and `ai-eval-gate.yml` have no `permissions` block. Actions pinned by tag, not commit. No Dependabot. |

## 4. Next small PRs

Each is one focused change. **Owner decision** marks a PR that creates cloud resources or spends money, chooses a cloud target, or touches an area in [doc 13's "Areas that need an owner review first"](13-e01-extraction-plan.md#areas-that-need-an-owner-review-first).

1. **Done** (section 4.1). **SBOM step in "Eunomia checks".** Run `pnpm sbom --sbom-format cyclonedx --prod` and upload the file as a run artefact (kept with the run on GitHub, nothing committed). Free, no new tool. No owner decision.
2. **Done** (section 4.1). **Dependency audit step.** Run `pnpm audit --prod --audit-level high` (fails on any high or critical advisory) with a reviewed allowlist file: each entry names the advisory, the package, why it is accepted and a review-by date, and an expired or unused entry fails the step, so the list can only be kept short. Starts empty, since today's result is clean. No owner decision; the allowlist's review rule is worth the owner's eye.
3. **Done** (section 4.2). **Secret-scan step.** Run secretlint (from npm, pinned in the lockfile) over the tracked files, with a small ignore list for the five known development and test connection strings above, each with its reason. A later step may add a history scan with gitleaks if its download is allowed. No owner decision.
4. **Image tags and release stamp.** Tag CI images with the commit (`eunomia-api:<sha>` as well as `:ci`), and pass the commit into the API image as `EUNOMIA_RELEASE` through a build argument, so every trace names the commit it came from. Changes both Dockerfiles and the workflow; pushes nothing. No owner decision.
5. **Production-ready image settings.** In the API Dockerfile: `ENV NODE_ENV=production` (so the start-up checks in section 1.3 are on by default; the compose file then has to set `NODE_ENV=development`, or the showcase switches, to keep the demo tokens working), a non-root `USER`, a `HEALTHCHECK` on `/health`, and the base image pinned by digest. Behaviour of the default image changes, so it needs its own PR and review. No owner decision.
6. **Graceful stop. Done** (branch `e10/graceful-stop`). A **signal** is a short message the operating system sends to a running program: a container platform stops a container by sending `SIGTERM` ("please stop") to its first process, waits a grace period, then sends `SIGKILL` (stop now, no tidying up); Ctrl+C in a terminal sends `SIGINT`. What changed:
   - `main()` in [`server.ts`](../../apps/api/src/server.ts) calls `stopGracefullyOnSignals` from [`shared/graceful-stop.ts`](../../apps/api/src/shared/graceful-stop.ts). On the first `SIGTERM` or `SIGINT` it closes the Fastify server once: new requests are refused, requests already running finish, then the `onClose` steps run (send the last trace spans, stop the review outbox timer, stop the server lock's heartbeat and release the lock, end the PostgreSQL pool). It then exits 0 (`EXIT_CLEAN`). If closing fails, or is still running after `GRACEFUL_STOP_LIMIT_MS` (25 seconds: the 20-second chat-turn deadline, the longest normal request, plus 5 seconds for the close steps), it exits 1 (`EXIT_STOP_FAILED`). A second signal while closing exits 1 at once.
   - While stopping, replies carry `Connection: close`, so a client that keeps its connection open for the next request (HTTP keep-alive) cannot hold the stop until the limit; Node drops only the connections that are idle when closing starts. Found by the test of a running request, which waited the full 25 seconds without it.
   - Open live-event streams (`/v1/realtime/stream`, developer view only) are ended when the server closes ([`routes/realtime.ts`](../../apps/api/src/routes/realtime.ts)); a stream never ends by itself, so it would otherwise hold every stop to the limit.
   - **The signal now reaches Node.** Checked here with pnpm 11 as the first process of a new process namespace (`unshare --pid`, the same arrangement as a container): `pnpm start` passes `SIGTERM` on but exits at once with code 1, and when a container's first process exits every other process in it is killed, so the close steps were cut short and every stop looked like a failure. Both Dockerfiles now start Node directly in exec form (a JSON list, so no shell sits in between): the API with `node --import ../../scripts/legacy-env-guard-preload.mjs --import tsx src/server.ts`, the web app with `node node_modules/next/dist/bin/next start` (Next.js closes on `SIGTERM` itself). The same check with these commands: the API logged its close and exited 0; the web app exited 0. No init process (`init: true` in compose) is needed: Node handles the signal itself and collects its own child processes when they end.
   - [`docker-compose.yml`](../../docker-compose.yml) gives the API `stop_grace_period: 30s` (Docker's default wait is 10 seconds, shorter than the API's limit); 30 seconds is also the default on Azure Container Apps and Kubernetes. A test keeps the three in step: the limit stays below `PLATFORM_STOP_GRACE_MS` (30 seconds) in `graceful-stop.ts`, and the compose file's value equals it. The limit's 20 seconds is imported from `DEFAULT_TURN_DEADLINE_MS` in `routes/chat-turn.ts`, not copied.
   - The development records server (`scripts/records-server.ts`) has no close steps and never runs in a container (it refuses production), so it is unchanged: Node's default on `SIGTERM`, ending at once, loses nothing there.
   - Tests: [`shared/graceful-stop.test.ts`](../../apps/api/src/shared/graceful-stop.test.ts) (close called once, a running request finishes before the exit, a failed or too-slow close exits non-zero, a second signal forces the exit; the process and its exit are stand-ins, so no signal reaches the test runner), [`server-stop.test.ts`](../../apps/api/src/server-stop.test.ts) (starts the server with the image's command, sends it `SIGTERM`, expects exit 0; with `EUNOMIA_DATABASE_URL` set it covers the pool and the lock too) and a stream test in [`routes/realtime.test.ts`](../../apps/api/src/routes/realtime.test.ts). The Docker images could not be built here (Docker Hub refused, section 2.3; `docker build --check` stops at the same base-image download), so the Dockerfile change is checked by the process-namespace runs above and by CI's Docker builds.
7. **Rollback runbook.** A short document: how a release is identified (the image tag and `EUNOMIA_RELEASE` from PR 4), how to put the previous image back, the rule that a release's database changes must work with the release before it (add, never drop or rename, in one release), how to check `/ready` and the policy audit chain (`policy-audit:verify`) afterwards, and how to rehearse it with the compose file. Docs only. No owner decision; its rehearsal on a real environment waits for PR 9.
8. **Workflow hardening.** Add `permissions: contents: read` to `ci.yml` and `ai-eval-gate.yml`, pin actions by commit, and add a Dependabot configuration for npm and GitHub Actions. No owner decision (Dependabot opens pull requests only).
9. **Choose the deployment target and write its IaC.** Azure Container Apps as in [plan.md](../plan.md), or a private host, then Bicep or Terraform for it, a registry, a secret store and the database. **Owner decision**: it chooses a cloud target, creates resources and spends money, and the plan's storage line needs updating first (section 1.8).
10. **Deploy and roll back once, with evidence.** A first deployment from the IaC, then a deliberate rollback following the runbook, with commands, logs and image digests recorded, closing the acceptance criterion. **Owner decision** (cloud resources and cost). Any change to `policy-audit/` storage for a deployment is also an owner-review area under doc 13.

### 4.1 Done: SBOM artefact and dependency audit (items 1 and 2 above, [PR #104](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/104))

Branch `e10/sbom-audit-steps`. Both are steps in "Eunomia checks" ([`eunomia-pr.yml`](../../../.github/workflows/eunomia-pr.yml)). They use only pnpm (11.13.1, the version pinned in `package.json`), GitHub's standard runner and no secrets.

**Dependency audit** (step "Dependency audit", after the layer boundary check): `node scripts/check-audit.mjs` from `eunomia/`. The script runs `pnpm audit --prod --audit-level high --json` (the packages the apps run with; the npm registry's audit service answers which installed versions have an advisory) and reads the JSON, because pnpm's own exit code cannot tell an accepted finding from a new one.

- **Fails on** any high or critical finding not accepted by the allowlist. Low and moderate findings never fail it (they show in a local `pnpm audit`).
- **The allowlist**: [`scripts/audit-allowlist.json`](../../scripts/audit-allowlist.json), a list named `accepted`. It starts empty, since today's audit finds nothing. Each entry has four fields, all required, and no others:
  - `advisory`: the advisory's GitHub id (GHSA, GitHub Security Advisory), for example `GHSA-abcd-1234-wxyz`; compared without regard to case;
  - `package`: the npm package it is reported against (an entry covers that advisory in that package only);
  - `reason`: why it is accepted for now (for example, the weak code is never reached and the fix waits for a parent package);
  - `reviewBy`: a date as YYYY-MM-DD; the entry counts up to and including that day (UTC).
- **The list's rules**, each a failure (exit 1): an entry past its review-by date (fix the finding, or review the reason and set a new date); an entry no high or critical finding matches (delete it), so the list can only hold findings that still exist; and an entry whose review-by date is **more than 90 days** after the run date (`MAX_REVIEW_DAYS` in the script). Ninety days, about a quarter, is long enough for a parent package to ship a fix and short enough that "accept for now" cannot quietly become "accept for ever". An entry with a missing field, an unknown field, an advisory that is not a GHSA id, an impossible date or a repeat is a usage error (exit 2), as is allowlist text that is not JSON.
- **pnpm's own ignore list is not a way round it.** pnpm can hide advisories itself (`auditConfig.ignoreGhsas` in `pnpm-workspace.yaml`), with no reason or date. pnpm still counts a hidden advisory in the report's totals, so the script checks that the high and critical totals equal the high and critical advisories it sees, and fails (exit 1) naming `auditConfig.ignoreGhsas` if not. This was chosen over refusing the setting outright because it checks what pnpm actually did, wherever the setting came from (the workspace file or a user or global configuration), without reading YAML, and it fails only when a high or critical finding was really hidden.
- **When the report cannot be trusted** the step fails with exit 3 and says why: the registry's audit service is down or unreachable (pnpm reports an error), the report is not JSON, it has no totals, or an advisory has a missing or unknown severity (for example `HIGH` in capitals, which would otherwise be skipped as "not high"). pnpm's `--ignore-registry-errors` would pass instead, but then a green step could mean "not audited"; a re-run costs less than a missed advisory.
- **Exit codes**: 0 clean; 1 a rule broken; 2 a usage error; 3 the audit could not be run or read.
- **Tests**: [`scripts/check-audit.test.mjs`](../../scripts/check-audit.test.mjs), 27 tests run by `pnpm test` (so by CI's test step). They feed the script saved fake reports with `--input`, a temporary allowlist with `--allowlist` and a fixed `--today`, so they need no network. Covered: a high or critical finding fails; an allowlisted one passes, also on its review-by day and whatever the advisory id's case; an entry with the right advisory but another package, or the right package but another advisory, does not cover the finding; an expired entry fails; an unused entry fails; a review-by date 90 days ahead passes and 91 fails; low and moderate findings pass; an entry for a finding that is only moderate is unused; a high advisory hidden by pnpm's ignore list fails and a hidden moderate one does not; an unknown or missing severity, a report that is not JSON, a report without totals and a registry error each exit 3; allowlist text that is not JSON, a missing reason, an unknown field, a repeat, an advisory that is not a GHSA id, an impossible date and an unknown argument each exit 2.
- **Mutation check**: each of 17 guards in the script (every rule and usage check above, including both halves of the allowlist match, package and advisory) was broken in turn on a copy, the tests run, and the original restored; at least one test failed every time. (The first version of this PR had no test for the advisory half of the match; the review caught it and the test was added.)
- **Run locally** (14 December 2026, against the real registry): "audit ok: 0 unaccepted high or critical findings, 0 allowlist entries"; with an unreachable registry address the script stopped with exit 3 and pnpm's message ("fetch failed").

**SBOM** (steps "Write SBOM (CycloneDX)" and "Upload SBOM as a run artefact", after the Docker builds, so an SBOM is kept only for a run whose checks passed): `pnpm sbom --sbom-format cyclonedx --prod --out eunomia-sbom.cdx.json`, uploaded with `actions/upload-artifact@v4` as the artefact `eunomia-sbom-cyclonedx` (in the run's "Artifacts" list on GitHub, kept for GitHub's default retention, 90 days unless the repository sets less). It lists every runtime package with its version, and the licence where pnpm could read one: 32 of the 247 components have none recorded (section 2.2). Nothing is committed; the file name is in `.gitignore` so a local run does not add it by mistake. Locally it wrote a CycloneDX 1.7 file with 247 components, the same as section 2.2. Still not covered: the images' operating-system packages (an image scanner, not in this PR).

### 4.2 Done: secret scan (item 3 above)

Branch `e10/secret-scan`. A **secret scan** searches the files for text that looks like a password, key or token committed by mistake. It is a step in "Eunomia checks" ([`eunomia-pr.yml`](../../../.github/workflows/eunomia-pr.yml)), "Secret scan", right after "Dependency audit": `node scripts/check-secrets.mjs` from `eunomia/`. Free, no network, no secrets.

- **The tool**: [secretlint](https://github.com/secretlint/secretlint), the scanner used for section 2.4, now a development dependency of the workspace, pinned in [`pnpm-lock.yaml`](../../pnpm-lock.yaml) and in `package.json` at exact versions: `secretlint` 14.1.0 and its recommended rule set `@secretlint/secretlint-rule-preset-recommend` 13.1.0 (the newest release of the rule set; it has no 14.x yet). The rules come from [`.secretlintrc.json`](../../.secretlintrc.json), which turns on the recommended set and nothing else.
- **What is scanned**: every file git tracks in the whole repository (`git ls-files`, from the repository root, so `.github/workflows/` is included, not only `eunomia/`). A tracked file is scanned even when a `.gitignore` rule matches it. secretlint itself skips binary files. Untracked files are not scanned: they cannot reach a pull request.
- **Fails on** any finding not on the ignore list. The step prints the file, the line and the kind of secret (for example `PostgreSQLConnection`, a PostgreSQL connection string with a password), **never the value found**: secretlint masks values in its report, and the script does not print the report's text.
- **The ignore list**: [`scripts/secret-scan-ignore.json`](../../scripts/secret-scan-ignore.json), a list named `ignored`, holding the five development and test connection strings of section 2.4. They are throwaway values: CI's own database that exists only for one run, a commented local development example, and made-up addresses in two test files that prove passwords are hidden. Each entry names **one exact place**, not a whole file, with five fields, all required, and no others:
  - `file`: the path from the repository root;
  - `line`: the line number of the finding;
  - `kind`: the kind of secret secretlint reports there (its message id);
  - `reason`: why the value there is safe;
  - `reviewBy`: a date as YYYY-MM-DD; the entry counts up to and including that day (UTC).
- **The list's rules**, each a failure (exit 1): an entry no finding matches (the value was removed, or its line moved: the message then names the new line); an entry past its review-by date; an entry whose review-by date is **more than 180 days** after the run date (`MAX_REVIEW_DAYS` in the script). 180 days, not the audit allowlist's 90, because these values are fixed test and development values that rarely change, while advisories move every week; twice a year is enough to confirm each is still only a throwaway value. A tracked `.secretlintignore` file fails too, so this reviewed list stays the only way to skip a finding. A malformed entry (missing or unknown field, a line that is not a whole number of 1 or more, an absolute path, an impossible date, a repeat) is a usage error (exit 2).
- **Why a script, not secretlint's own ignore settings**: secretlint can skip whole files (`.secretlintignore`) or skip a value pattern everywhere (`allows` in its config), and neither says when it stops matching. The script gives exact places and fails on an entry nothing matches, like the audit allowlist (section 4.1).
- **The cost of exact places**: an edit that moves a listed line (for example a new step above the test database address in `eunomia-pr.yml`) fails the step until the entry's `line` is updated; the message gives the new number. That is on purpose: the reviewer sees that the value moved.
- **If the scan cannot run** (git or secretlint fails, or its report is not what the script expects) the step fails with exit 3 rather than pass unscanned. **Exit codes**: 0 clean; 1 a rule broken; 2 a usage error; 3 the scan could not be run.
- **Tests**: [`scripts/check-secrets.test.mjs`](../../scripts/check-secrets.test.mjs), 14 tests run by `pnpm test`. Most build a small git repository in a temporary folder, with a fake connection string **built at run time by joining pieces**, so the repository never holds a literal a scanner would flag. Covered: a clean repository passes; a fake secret fails, and the output names its place but not the value; a tracked file matched by `.gitignore` is still scanned; a listed finding passes, also on its review-by day; the day after fails; 180 days ahead passes and 181 fails; an unused entry fails; an entry for another line, file or kind does not cover a finding, and a moved line is named; a tracked `.secretlintignore` fails; nine malformed lists and an unknown argument exit 2; a folder that is not a git repository exits 3; and the real repository passes with the real list.
- **Run for real** (14 December 2026): "secret scan ok", every tracked file checked, 5 findings, all on the ignore list (5 entries, all in date and used); about one second.

**Git history (gitleaks).** The step above scans today's files only, so a secret committed and later removed would not show. [gitleaks](https://github.com/gitleaks/gitleaks) scans every commit. Its release download worked in this session (it was refused when section 2.4 was written): version 8.28.0 for Linux, checked against the release's published SHA-256 checksums, run once by hand with `gitleaks git --redact` (values hidden) over the full history of every branch fetched (235 commits). It reported 21 findings, none a real secret: test constants named like secrets in test files (for example a fake session secret in the web app's sign-in tests), request idempotency keys (a label that stops a request being applied twice, not a secret) in tests, cache keys in two course lesson files outside `eunomia/`, and two `curl` examples in `eunomia/README.md` and `docs/auth-model.md` sending a published demo sign-in token to `localhost`. **Not added to CI in this PR**: it would need a binary download with a checksum check on every run, a full-history checkout, and its own reviewed list for those 21 findings. That is a separate small PR if wanted.

## 5. Checks run for this document

- `pnpm audit --prod` and `pnpm audit` (section 2.1).
- `pnpm sbom` four ways, twice for the runtime workspace to test determinism (section 2.2).
- `docker build` for the API image: refused at the base-image download (section 2.3).
- secretlint over every tracked file (section 2.4).
- `pnpm format:check`, `pnpm lint` and `pnpm eval:manifest --check` before committing; no file pinned by the gate manifest changed, so the manifest was not regenerated.
- For item 3 (section 4.2): `node scripts/check-secrets.mjs` against the real tree, its 14 tests, gitleaks once over the git history, and `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm -r test`, the layer boundary check and `pnpm eval:manifest --check` before committing.
