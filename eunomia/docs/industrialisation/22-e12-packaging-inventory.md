# E12 inventory: how Eunomia is packaged, versioned and picked up by a developer today

Date: 15 December 2026. Branch `e12/inventory`, based on `industrialisation/eunomia` at [`301fb07`](https://github.com/IcodeNet/enterprise-sovereign-hub/commit/301fb07ea89fca0ae1588b28c3fa8080f7466cff) ("E11: model and tool breakers shared through PostgreSQL (doc 19 item 9, part 4) (#147)").

This is the first step of E12, the workstream for product packaging and developer experience ([issue #13](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/13), "Product packaging and developer experience"). Its controls say "Audit existing code first", so this document only writes down what exists, tries the documented getting-started path in a fresh worktree, and lists the gaps against the issue's acceptance criteria. **It changes no code and no CI.** No model was called, no cloud resource was touched, nothing was published, and the shared development database (PostgreSQL on port 5433, used by `pnpm test`) was not stopped or changed: the trial used its own throwaway database.

Words used below:

- **Package**: one folder with its own `package.json` (the file that names it, gives its version and lists what it needs). **Workspace**: the set of packages in `eunomia/` that pnpm (the package manager this project uses) installs and links together, listed in [`pnpm-workspace.yaml`](../../pnpm-workspace.yaml). Inside the workspace one package uses another with `workspace:*`, so nothing has to be published for that to work.
- **SDK** (software development kit), here also called the **client**: a small library a developer adds to their own program so it can call an API with typed methods instead of writing raw HTTP requests. Eunomia's is `@eunomia/client`.
- **Public API** (or **partner API**): the routes under `/public/v1` that a platform's own server calls (the platform is the business buying the agent, a savings platform or a council), described in [`docs/public-api.md`](../public-api.md). Not the same as the `/v1/*` routes the web chat app uses.
- **OpenAPI specification** (the **spec**): a standard machine-readable description of an HTTP API (every route, what it accepts and what it returns), here [`docs/public-api.openapi.json`](../public-api.openapi.json). Tools can generate clients and reference pages from it.
- **Publish**: upload a package to a **registry** (a public store of packages, such as npm's registry at npmjs.com or GitHub Packages) so anyone can install it with `npm install`. A package marked `"private": true` cannot be published: pnpm and npm refuse.
- **Entry point**: the file a program gets when it imports a package. A **built** entry point is compiled JavaScript in `dist/`; a **source entry point** is the TypeScript source in `src/`, which only works inside a project that runs TypeScript directly (this one uses `tsx` for that).
- **Licence**: the written permission that says what others may do with the code. With no licence, copyright law gives others no right to copy, change or reuse it, even when they can read it. An **SPDX identifier** is the short standard name of a licence (for example `MIT` or `Apache-2.0`) put in a package's `license` field.
- **Semantic versioning** (semver): version numbers written `MAJOR.MINOR.PATCH`, where a change that can break a user's code raises MAJOR, a new feature raises MINOR and a fix raises PATCH. A **breaking change** is one that can stop a working caller from working (a removed route or field, a renamed field, a new required field).
- **Changelog**: a file listing, for each version, what changed, in words a user can act on.
- **API compatibility test**: an automatic check that a new version of the API still accepts everything the old version accepted and still returns everything it promised, so an existing caller keeps working. It differs from a **drift test**, which only checks that the spec and the code (or the client) still match each other today.
- **Getting started** (or **time to first call**): the path a new developer follows from a fresh copy of the repository to a first working request, and how long it takes.
- **Seed data**: sample records loaded into a fresh database so the product can be tried straight away.
- **CLI** (command-line interface): commands typed in a terminal. Here, the `pnpm <script>` commands and the scripts behind them.
- **Image**: a packaged copy of an app and everything it needs to run, built from a Dockerfile (described in [doc 18](18-e10-deployment-inventory.md), section 1.1). **Registry** for images: a store such as GitHub Container Registry (GHCR) from which a server pulls an image.
- **Supported target**: a combination of operating system, runtime versions (Node.js, PostgreSQL) and hosting method that the project promises to install and upgrade on, and tests.
- **Upgrade**: replacing a running version with a newer one while keeping its data; for Eunomia that includes the database changes a new version makes when it starts ([doc 18](18-e10-deployment-inventory.md), section 1.5).

## 1. What exists today

All paths are under `eunomia/` unless written otherwise.

### 1.1 The packages and how they are built

Every package in the workspace is version `0.1.0`, `"private": true`, and has **no `license` field**. The workspace root ([`package.json`](../../package.json)) is the same, and pins the package manager with `"packageManager": "pnpm@11.13.1"` (corepack, the tool shipped with Node.js that installs the pinned pnpm, reads this field).

| Package | What it is | Entry point | Build step |
|---------|------------|-------------|------------|
| `@eunomia/api` ([`apps/api`](../../apps/api)) | The Fastify API server | Source: exports `./*.js` mapped to `./src/*.ts`; started with `tsx` | None: runs TypeScript directly, in development and in its image |
| `@eunomia/web` ([`apps/web`](../../apps/web)) | The Next.js chat app | Next.js app | `next build` (its `prebuild` builds the design tokens first) |
| `@eunomia/client` ([`packages/client`](../../packages/client)) | The SDK for the public API (section 1.2) | Built: `dist/index.js` and `dist/index.d.ts`; `files: ["dist"]` | `tsc -p tsconfig.build.json` after cleaning `dist/` |
| `@eunomia/design-tokens` ([`packages/design-tokens`](../../packages/design-tokens)) | Colours and type shared by the book and the web app | Named files: `./theme.css`, `./controls.css`, `./tokens.json` and others; has a `files` list and a `prepack` step | `node ./scripts/build-theme.mjs` writes `dist/theme.css` |
| `@eunomia/tools` ([`packages/tools`](../../packages/tools)) | Tool contracts and the in-memory mock data | Source: `./src/index.ts` and `./kit` → `./src/kit.ts` | None |
| `@eunomia/knowledge`, `@eunomia/pipeline`, `@eunomia/savings-engine` | FAQ search, the turn pipeline, savings calculations | Source: `./src/index.ts` | None |
| `@eunomia/evals` ([`packages/evals`](../../packages/evals)) | Evaluation suites and the release gate | No entry point; used through its scripts | None. Its gate and comparison code is a [doc 13 owner-review area](13-e01-extraction-plan.md#areas-that-need-an-owner-review-first) |

So **only two packages could be packed as they stand**: `@eunomia/client` (built `dist/`, a `files` list) and `@eunomia/design-tokens` (a `files` list and a `prepack` step). Every other package points at its TypeScript source and can only be used inside this workspace.

**Builds today.** `pnpm build` in `eunomia/` runs every package's `build` script (`pnpm -r build`): the client, the design tokens and the web app. "Eunomia checks" (the CI workflow [`eunomia-pr.yml`](../../../.github/workflows/eunomia-pr.yml), run on every pull request) runs it, then the tests. **Nothing publishes a package anywhere**: no workflow has a publish step, and `pnpm publish --dry-run --filter @eunomia/client` answers "There are no new packages that should be published" because the package is private (section 2.4).

**Supported versions are not written down for developers.** No package has an `engines` field (the `package.json` field that states which Node.js versions it runs on), and there is no `.nvmrc` or `.node-version` file (files that tell a Node.js version manager which version to use). Node.js 22 is what the images ([`apps/api/Dockerfile`](../../apps/api/Dockerfile), base `node:22-alpine`) and CI (`node-version: 22`) use; PostgreSQL 17 is what CI's database service and the local [`postgres/docker-compose.yml`](../../postgres/docker-compose.yml) use. The client's README says "Node 18 or later" (it needs the global `fetch`).

### 1.2 The SDK: `@eunomia/client`

Added by [PR #50](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/50) ("E12: @eunomia/client, a typed client for the partner API"), merged 9 December 2026. Its README is [`packages/client/README.md`](../../packages/client/README.md).

- **What it does.** `createEunomiaClient({ baseUrl, platformKey })` returns one method per operation in the spec (seven: start, read and finish a conversation, send a message, set who it is assigned to, confirm a write and read a write). Every failure throws `EunomiaApiError`, which carries the HTTP status, the API's error code, the trace id to quote when asking for help (`requestId`) and whether trying again may work (`retryable`); it never contains the platform key. No runtime dependencies; uses the global `fetch`.
- **Generated from the spec.** [`src/generated/api.ts`](../../packages/client/src/generated/api.ts) (the request and response types and a table of every operation's method and path) is written by [`scripts/generate.mjs`](../../packages/client/scripts/generate.mjs) from [`docs/public-api.openapi.json`](../public-api.openapi.json). The spec has no `operationId` fields (the standard OpenAPI name for an operation), so the method names are listed in the generator (`OPERATION_NAMES`). The rest (`src/client.ts`, `src/errors.ts`) is written by hand. The spec itself is generated from the API's own route schemas by `pnpm --filter @eunomia/api public-openapi` ([`apps/api/src/scripts/public-openapi.ts`](../../apps/api/src/scripts/public-openapi.ts), with [`routes/public-api-spec.ts`](../../apps/api/src/routes/public-api-spec.ts)).
- **Kept in step by tests, all in `pnpm test` and so in CI:**
  - [`apps/api/src/routes/public-api-spec.test.ts`](../../apps/api/src/routes/public-api-spec.test.ts): the committed spec is what the code generates, and every public route is in it and nothing else is.
  - [`packages/client/src/drift.test.ts`](../../packages/client/src/drift.test.ts): every path and method in the spec has a client method, the client has no method the spec does not describe, each method sends the method and path the spec gives, and the committed generated types are what the generator makes now.
  - [`apps/api/src/public-client.e2e.test.ts`](../../apps/api/src/public-client.e2e.test.ts): starts the real API on `127.0.0.1` and runs a partner's flow through the **built** client (so `pnpm build` must run first, which CI does).
- **Status: private.** Its `package.json` says "Not published: no licence has been chosen yet." The README tells a developer to use it from inside the workspace with `"@eunomia/client": "workspace:*"`. The [public API's status table](../public-api.md#status) lists it as item 10, "Done … Private until a licence is chosen".

### 1.3 Licence

- **No licence file anywhere** in the repository: no `LICENSE`, `LICENCE` or `COPYING` at the root, in `eunomia/` or in any package (searched with `find -iname "LICENSE*"`, outside `node_modules`). GitHub's own reading of the repository agrees: licence "none".
- **No `license` field** in any of the ten `package.json` files of the workspace.
- **The repository is public** on GitHub. Anyone can read the code, but with no licence nobody else has the right to copy, change or reuse it. That is the safe default until the owner chooses; it also means no outside developer can lawfully use the SDK yet, published or not. (This is a description of the general rule, not legal advice.)
- **Third-party licences** of what the apps ship are listed in the SBOM (software bill of materials) that CI writes on every run ([doc 18](18-e10-deployment-inventory.md), section 2.2: mostly MIT and Apache-2.0, one LGPL-3.0-or-later image library used by Next.js, one CC-BY-4.0 data package). They matter for the licence choice: whatever the owner picks has to sit alongside them.

### 1.4 Versioning and changelog

- **Package versions**: `0.1.0` everywhere and never changed. No tool or rule raises them.
- **Git tags**: two, `baseline-2026-12-09` (the E00 baseline, [doc 12](12-e00-baseline-gates.md)) and `book` (the published book). **No GitHub releases** (the API's list of releases is empty).
- **Release identity for images**: the git commit, stamped into each image as `EUNOMIA_RELEASE` and its labels ([doc 18](18-e10-deployment-inventory.md), section 4.3). This names a build, not a version a customer can read as "newer" or "compatible".
- **The public API's version rule** ([`docs/public-api.md`, "Versioning"](../public-api.md#versioning)): new fields and new values do not change the version and clients must ignore what they do not know; removing or renaming anything means `/public/v2`, with the old version kept running "for a stated period (a contract term, owner to set)". The spec's own `info.version` is `1.0.0`, set by hand in `routes/public-api-spec.ts`, with no rule for when it changes and no link to the client's `0.1.0`.
- **Changelogs**: only one, for the evaluation datasets ([`packages/evals/data/datasets/CHANGELOG.md`](../../packages/evals/data/datasets/CHANGELOG.md)). None for the API, the spec, the client or the apps. Changes to the public API are recorded in prose inside `docs/public-api.md` (for example "Upgrading (#47)", the partner scoping of writes from [issue #47](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/47), "Scope partner write requests to the partner's key") and in the [roadmap](../roadmap.md).

### 1.5 Install and upgrade documentation

- **Install**: the `eunomia/` [README](../../README.md), "Run it" (`pnpm install`, then `pnpm dev` or `pnpm dev -- --no-langfuse`), "Auth model" (sign-in tokens), "Containerized run" (`docker compose up --build`), and "Local Langfuse telemetry". There is no separate install guide, and no list of what must be installed first (Node.js 22, pnpm through corepack, Docker for the database and Langfuse).
- **Upgrade**: scattered, with no single guide:
  - [`docs/public-api.md`](../public-api.md) has three upgrade notes, each a paragraph that starts with a bold "Upgrading", all in its section ["Customers a partner may act for"](../public-api.md#customers-a-partner-may-act-for):
    - the first (the paragraph that starts "**Upgrading.** The table is made the first time"): the table of which customers each partner may act for is made the first time a server or the key tool starts on the new version, and every partner is then allowed the customers of its existing conversations; customers new after the upgrade need `grant-customer`. The note after it says to review each partner's list (`platform-key list-customers`) after upgrading;
    - "Upgrading (#47)" (the paragraph that starts with those words): stop every API server on the older version first (no rolling deploy, that is, no replacing servers one at a time while the others keep serving), and what the first start does to the `platform_writes` table (the record of changes customers confirmed on a card);
    - the last (the paragraph that starts "**Upgrading.** Restart every API server together", just before "Retries"): restart every API server together, because a server still on the old version ignores which partner owns a conversation and would let one partner's key reach another's.

    Next to them, "Moving existing data off `legacy`" (`platform-key move-legacy`). `legacy` is the partner name given to every key and conversation made before partners existed (installations then served a single partner, so they had no name for it); `move-legacy` hands all of that to the first real partner when it is named.
  - [`docs/runbooks/rollback.md`](../runbooks/rollback.md): how to find which release runs and put the previous one back, written for any container platform.
  - `pnpm --filter @eunomia/api policy-audit:migrate`: the one-off upgrade of the file-based policy audit log (the `policy-audit/` area is a doc 13 owner-review area; mentioned only).
  - [`scripts/migrate-env-names.mjs`](../../scripts/migrate-env-names.mjs): renames old `JEVES_*` settings in local `.env` files (README, "Renamed from Jeves").
  - Database changes are made by each store at start-up and so far only add tables and columns ([doc 18](18-e10-deployment-inventory.md), section 1.5). No test starts an older release's database under a newer release.

### 1.6 API reference documentation

- [`docs/public-api.md`](../public-api.md) (394 lines): the hand-written reference and design for `/public/v1`: platform keys, which customers a partner may act for, conversations, messages, retries, errors and their codes, versioning, writes, and a status table.
- [`docs/public-api.openapi.json`](../public-api.openapi.json): the generated spec (OpenAPI 3.1.0, seven paths).
- The client README's method table maps each method to its route.
- **Not present**: no rendered reference page (an HTML page made from the spec), and the running API does not serve its spec (no route returns it). The web chat's own `/v1/*` routes have no spec: they are internal to this product, not a partner contract.

### 1.7 Examples

- **No `examples/` folder** and no runnable sample project.
- Code samples live in the client README (a short TypeScript flow and error handling) and in `docs/public-api.md` (curl-like request sketches).
- The closest thing to a runnable example is the end-to-end test [`apps/api/src/public-client.e2e.test.ts`](../../apps/api/src/public-client.e2e.test.ts), and the .NET black-box client used by the C# end-to-end suite ([`e2e/Eunomia.E2E.BlackBox/EunomiaApiClient.cs`](../../e2e/Eunomia.E2E.BlackBox/EunomiaApiClient.cs)), which calls the web chat routes, not the public API.
- The client README's example message, "When is my bin collected?", is a council question; on the default installation (`eunomia`, a savings installation) it is answered with a refusal and a hand-off (section 2.3), which is correct behaviour but confusing as a first example.

### 1.8 The CLI and scripts surface

There is no single command (no package has a `bin` field, the `package.json` field that installs a named command). Everything is a `pnpm` script:

| Where | Scripts | Notes |
|-------|---------|-------|
| Workspace root [`package.json`](../../package.json) | `dev`, `dev:stop`, `dev:api`, `dev:web`, `dev:no-langfuse`; `db:up`, `db:down`; `langfuse:up`, `langfuse:down`; `build`, `typecheck`, `test`, `lint`, `format`, `format:check`; `eval:*` (12 evaluation commands); `load:offline`, `fault:db` ([doc 19](19-e11-resilience-inventory.md)); `e2e:playwright` and variants | `dev` is the documented start ([`scripts/dev.mjs`](../../scripts/dev.mjs)): it fills in demo sign-in tokens and the allowed web address when they are unset. `dev:api` and `dev:web` start one app alone and do **not** (section 2.3); the README says so since item 1 (section 4). `db:up` and `langfuse:up` need Docker. |
| `@eunomia/api` ([`apps/api/package.json`](../../apps/api/package.json)) | `platform-key` (`create`, `list`, `rotate`, `revoke`, `move-legacy`, `grant-customer`, `revoke-customer`, `list-customers`), `erase-customer`, `public-openapi`, `records:brookfield`, `records:tidewell`, `verifier:baseline`, `mirror:experiment`, `prepush:startup-check`, `policy-audit:*` | Run as `pnpm --filter @eunomia/api <script>`. Each script's usage is in a comment at the top of its file. `platform-key` needs `EUNOMIA_DATABASE_URL`; when this document was written it stopped before printing its usage without it, even with `--help` (section 2.3). Since item 3 (section 4), `--help` and `-h` print the usage without a database. `load:offline` and `fault:db` do have `--help`. |
| `@eunomia/client` | `generate`, `generate:check`, `build`, `test` | Section 1.2. |
| [`scripts/`](../../scripts) | `check-audit.mjs`, `check-boundaries.mjs`, `check-secrets.mjs`, `migrate-env-names.mjs`, `dev-stop.mjs` and the test harness scripts | Run with `node scripts/<name>.mjs`. |

### 1.9 Seed data

There is **no database seed step**. The product works out of the box because its sample data is not in the database:

- The demo customers' accounts and the product list are an in-memory mock store in [`packages/tools/src/mock-store.ts`](../../packages/tools/src/mock-store.ts).
- Each installation's settings, FAQ corpus and test profiles are files in [`clients/`](../../clients) (`eunomia`, the default; `brookfield`, a fictional council; `tidewell`, a fictional savings platform). `pnpm --filter @eunomia/api records:brookfield` and `records:tidewell` start a fictional platform's records server on loopback for the installations whose tools call one.
- The demo sign-in tokens are published in [`apps/api/src/auth/demo-tokens.ts`](../../apps/api/src/auth/demo-tokens.ts) and supplied by `pnpm dev` (refused in production, [doc 18](18-e10-deployment-inventory.md), section 1.3).
- **For the public API** a developer must make a platform key and grant it a customer by hand, two commands that need the database (section 2.3).

### 1.10 The images from E10

From [doc 18](18-e10-deployment-inventory.md) (the E10 inventory) and its finished items 4 to 8:

- Two images, [`apps/api/Dockerfile`](../../apps/api/Dockerfile) and [`apps/web/Dockerfile`](../../apps/web/Dockerfile): base pinned by digest (the content fingerprint of one exact image), `NODE_ENV=production` by default, run as the unprivileged `node` user, a `HEALTHCHECK`, Node started directly so it receives the stop signal, the commit stamped as `EUNOMIA_RELEASE` and in standard OCI labels (OCI, the Open Container Initiative, sets the common format for images; its labels are name=value notes kept inside an image, here the commit, the source repository and the build time, which tools can read without running it).
- CI builds both on every pull request, tags them `ci` and with the commit, and **throws them away**: nothing is pushed to a registry. So there is no image a customer could pull and run.
- The API image carries development packages, because it runs TypeScript through `tsx` (a development tool) rather than from a compiled build (doc 18, section 3, "Clean deployment evidenced").
- [`docker-compose.yml`](../../docker-compose.yml) runs both locally for the demo, with the published demo tokens and `NODE_ENV: development` on purpose.
- Choosing where images are kept and where they run is doc 18's item 9 ("Choose the deployment target and write its IaC"; IaC, infrastructure as code, means describing the servers, database and network in files kept in the repository, so they can be created again the same way instead of by hand in a cloud console), an **owner decision**; its item 10 is the first real deployment and rollback.

## 2. Free local evidence (15 December 2026)

### 2.1 Conditions

A second, fresh git worktree (a separate checkout of the same repository) at the base commit, made only for this trial, with no `.env` files and no model keys set. Shared two-core workspace machine, Node.js 22.23.5, pnpm 11.13.1. **No Docker engine was running**, and this workspace's network refuses Docker Hub ([doc 18](18-e10-deployment-inventory.md), section 2.3), so every step that needs Docker was not run. Where the README would use `pnpm db:up` (PostgreSQL 17 in Docker), the trial started its own throwaway PostgreSQL 16 under `/tmp` on a spare port, and removed it afterwards.

### 2.2 The README path, timed

| Step (README, "Run it") | Result | Time |
|-------------------------|--------|------|
| `pnpm install` with pnpm's package store already filled | Clean; no question about build scripts | 3 s |
| `pnpm install` with an empty package store (`--store-dir` set to a new folder) | Clean | 8 s |
| `pnpm approve-builds esbuild` ("one-time if pnpm asks") | Not needed: pnpm did not ask, because [`pnpm-workspace.yaml`](../../pnpm-workspace.yaml) already allows esbuild's build script (`allowBuilds`) | n/a |
| `pnpm dev -- --no-langfuse` until both `http://127.0.0.1:8787/health` and `http://localhost:3000/chat` answered 200 | Worked. The API answered within a few seconds; the web app's first `/chat` request compiled for 19.8 s (Next.js compiles a page on first visit in development) | 29 s |
| First chat turn: "what's my balance?" through the web app's `/api/chat` with the demo token, then "what savings products do you have?" straight to the API | Both answered (`reply_served`, with the account summary and the product list) | under 1 s each |
| `pnpm build` (whole workspace) | Exit 0; no tracked file changed afterwards | 57 s |

So a developer with Node.js 22 already installed reaches a working chat in **under a minute** on this machine, without a database (the API keeps its records in files in development and logs a warning that goals are lost on restart).

### 2.3 The SDK path, timed, and where it broke

Following [`packages/client/README.md`](../../packages/client/README.md) and [`docs/public-api.md`](../public-api.md):

| Step | Result | Time |
|------|--------|------|
| `pnpm --filter @eunomia/api platform-key create --name=... --partner=...` without a database | Refused: "EUNOMIA_DATABASE_URL is not set: keys live in the database only." Same answer with `--help`, so the usage cannot be read without a database | n/a |
| The same with `EUNOMIA_DATABASE_URL` set to the throwaway database | Made a key (the secret is printed once; it was a throwaway key on a throwaway database) | 1.2 s |
| `platform-key grant-customer --partner=... --customer=customer-001` | "Partner … may now act for customer "customer-001"." | about 1 s |
| `pnpm dev:api` with the database set, to start only the API | **Failed at start**: "Missing auth token map. Set EUNOMIA_AUTH_TOKENS_JSON …". Only `pnpm dev` fills in the demo tokens; the README's "Auth model" section explains the setting, but "Run it" does not mention `dev:api` | n/a |
| `pnpm dev -- --no-langfuse` with the database set | Worked; `/ready` answered `"ready": true` with every store "ok (database)" | about 30 s |
| `pnpm --filter @eunomia/client build` | Built `dist/` | 3.9 s |
| A small script (outside the repository) importing the built client and running the README's flow: start a conversation, send a message, send it again with the same id, read the conversation, finish it, then start one for a customer not granted | Every call worked. The same message id and body returned the same stored reply (the fields were equal; only their order differed). The customer not granted gave `EunomiaApiError` with status 404 and code `not_found`, as documented. The README's message "When is my bin collected?" got `outcome: policy_denied` on this savings installation (section 1.7) | 0.16 s for the whole flow |

**Not tried**, because they need Docker: `pnpm db:up`, `pnpm dev` with local Langfuse, and `docker compose up --build`. The two images are built on every pull request by "Eunomia checks", which is the evidence that they build.

### 2.4 What a packed SDK would contain

`pnpm pack` in `packages/client` (packing makes the archive that publishing would upload; it uploads nothing) gave an 8.6 KB archive with `README.md`, `package.json` and `dist/` (JavaScript, type declarations and source maps for `client`, `errors`, `generated/api` and `index`). It has **no licence file and no `license` field**, no `repository` field (the link back to the source) and no `engines` field. The source maps point to `src/` files that are not in the archive. `pnpm publish --dry-run --filter @eunomia/client` (a rehearsal that sends nothing) answered "There are no new packages that should be published", because the package is private.

## 3. Gaps against issue #13

The issue's acceptance criteria: "Clean install and upgrade on supported targets; API compatibility tests pass." Its scope: "Reuse OpenAPI, pnpm and setup scripts; version SDK, install and upgrade documentation."

| Area | Today | Gap |
|------|-------|-----|
| **Supported targets** | Node.js 22 and PostgreSQL 17 in CI and the images; the client says Node 18 or later. | None named. No `engines` field, no version file, no list of which operating systems, runtimes, database versions and hosting methods are promised. Without that list "on supported targets" cannot be checked. Which hosting targets count is tied to [doc 18](18-e10-deployment-inventory.md)'s item 9 (an owner decision). |
| **Clean install evidenced** | Section 2: install, start and a first turn worked from a fresh worktree in under a minute; CI installs with `--frozen-lockfile` and builds both images. | Done by hand once, here; not repeated by any check. No install from a pushed image (none is pushed). README's steps were slightly out of date (section 2.2, `approve-builds`; `pnpm install` without `--frozen-lockfile`, which may change the lockfile); fixed by item 1. |
| **Upgrade evidenced** | Store changes are additive; scattered upgrade notes (section 1.5); a rollback runbook. | No upgrade guide, no test that starts the previous release's database under the new release and checks the data still reads, no recorded upgrade. |
| **API compatibility tests** | Drift tests keep the spec, the routes and the client in step **with each other** (section 1.2). | Nothing compares the spec with the **last released** spec, so a removed route, a renamed field or a newly required field would pass every check as long as the code, spec and client were changed together. The versioning rule in `docs/public-api.md` is not enforced by a test. Fixed by item 5. |
| **SDK versioned** | `0.1.0`, private, built entry point, generated types. | No version rule (when it moves, how it relates to the spec's `1.0.0`), no changelog, not published, no licence. |
| **Licence** | None anywhere; the repository is public. | No licence for the repository, the client or the design tokens. Blocks publishing and any outside use. |
| **Install documentation** | README sections. | No single "install" page with prerequisites (Node.js 22, corepack, Docker for the database), the database step, and the public API's key and grant steps in one place. |
| **Upgrade documentation** | Spread over four places (section 1.5). | No single "upgrade" page. |
| **API reference** | Hand-written reference and the generated spec. | No rendered reference page; the API does not serve its spec. |
| **Examples** | README snippets; the end-to-end test. | No runnable example project, and none checked by CI. The first example message is answered with a refusal on the default installation. |
| **CLI** | Many `pnpm` scripts, each documented in its file header. | No single list of commands. (`platform-key` gave no usage without a database; fixed by item 3.) |
| **Images** | Built, hardened and stamped in CI (doc 18). | Not pushed, not versioned beyond the commit, API image carries development packages. Owned by E10 (doc 18, items 9 and 10). |

## 4. Next small PRs

Each is one focused change. **Routine** marks a PR that can be done now, costs nothing, and touches no [doc 13 owner-review file](13-e01-extraction-plan.md#areas-that-need-an-owner-review-first). **Owner decision** marks one that spends money, needs a licence or brand choice, touches a doc 13 owner-review file, or is reserved for the grant's research work under [doc 09](09-grant-evidence-matrix.md) (which reserves "novel claim verification, policy reasoning and assurance experiments"; nothing in E12 needs those, and any overlap goes to scope review first, as the issue's controls say).

1. **Done ([PR #152](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/152)). Routine. README "Run it" brought up to date.** Say what must be installed first (Node.js 22; `corepack enable` for the pinned pnpm; Docker only for the database and Langfuse), use `pnpm install --frozen-lockfile`, drop or reword the `approve-builds` line (pnpm no longer asks), and say that `pnpm dev:api` alone needs `EUNOMIA_AUTH_TOKENS_JSON` (or use `pnpm dev`). Docs only. *Done:* "Run it" now lists what to install first, uses `--frozen-lockfile`, says why there is no `approve-builds` step, adds `pnpm dev:stop`, and shows the two settings `pnpm dev:api` needs on its own (`EUNOMIA_AUTH_TOKENS_JSON` and `EUNOMIA_ALLOWED_ORIGINS`; the second was found missing too during the trial) and how to set a database. No code changed: a built-in default sign-in list for `dev:api` would weaken the API's rule of refusing to start without one. Each step was tried in a fresh worktree with its own throwaway database; `pnpm db:up` and Langfuse were not, because they need Docker.
2. **Routine. A partner quick start.** One short section (in `docs/public-api.md` or a new `docs/getting-started-public-api.md`) that strings together the steps of section 2.3: start the database, `pnpm dev`, `platform-key create`, `grant-customer`, build the client, run a first call. Use a savings question as the first message, and say which installation answers council questions. Docs only.
3. **Done ([PR #152](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/152)). Routine. `platform-key --help` without a database.** Print the usage before checking `EUNOMIA_DATABASE_URL`, with a test. Small code change in `apps/api/src/scripts/` (not an owner-review area). *Done:* `--help` or `-h` anywhere on the command line prints the usage and exits 0 without connecting; every command still stops with exit code 2 when `EUNOMIA_DATABASE_URL` is not set. Tested in [`apps/api/src/scripts/platform-key-help.test.ts`](../../apps/api/src/scripts/platform-key-help.test.ts).
4. **Routine. State the development versions.** An `engines` field (Node.js 22) in the workspace root and an `.nvmrc`, and correct the client README's "Node 18 or later" to what CI actually tests, or add a CI job on the older version if 18 is to be kept. This states what the project is tested on; it is not the product's promise of supported targets (item 11).
5. **Done ([PR #154](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/154)). Routine. API compatibility test.** Commit the current spec as the released `/public/v1` baseline and add a test that fails when the generated spec drops a path, operation, response field or enum value, renames one, or makes an optional request field required, following the rule already written in `docs/public-api.md`, "Versioning". A deliberate break then needs a new `/public/v2` or a reviewed update of the baseline. Free and offline; this is what the acceptance criterion "API compatibility tests pass" needs. *Done:* the frozen v1 spec is [`docs/api-baselines/public-api.v1.openapi.json`](../api-baselines/public-api.v1.openapi.json), with a [README](../api-baselines/README.md) that says it is replaced only for a deliberate new major version, an owner decision (item 15). `pnpm api:compat` ([`scripts/check-api-compat.mjs`](../../scripts/check-api-compat.mjs), no dependencies) fails on a removed path or method, a removed or renamed response field (or one no longer always present), a new required request field or parameter, a narrowed type, allowed value or request limit, and a removed status code, and prints each with its route; additions pass. It refuses, rather than passes, a spec using an OpenAPI feature it does not read (such as `$ref`). Tested in [`scripts/check-api-compat.test.mjs`](../../scripts/check-api-compat.test.mjs) (one small spec per rule, an additive change, and the v1 spec against itself and against today's spec), run by `pnpm test`; "Eunomia checks" runs `pnpm api:compat` as its own step. *Follow-up ([issue #155](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/155), from the review of PR #154):* four gaps closed. (1) A stricter sign-in now fails: a change to an operation's `security` (which sign-in it needs) that refuses a caller signed in the way v1 allowed, such as a new scope (a named permission), a second sign-in method needed as well, or a changed definition of the method in `components.securitySchemes`. The method's name does not matter, only what a caller must send. A looser sign-in (no sign-in, or another way in) passes, because no partner's code breaks, but is printed as a "Note:" line so the reviewer sees that a route was opened up; refusing it would leave a deliberate change no way through but a new major version. (2) A stricter `propertyNames` (the rule for which key names an object such as `metadata` may use) in a request now fails. (3) A response list whose `items` (the schema of its entries) was removed now fails. (4) The sentence above is now true for OpenAPI keys as well as schema keywords: a key the check does not read, at the level of the spec, a path, an operation, a parameter, a request body, a response or a content type (for example `callbacks`, a response's `headers`, path-level `parameters`, a parameter's `style`, or an `x-` extension key), stops it with exit code 2, in the baseline as well as the current spec. The message for a removed default response now reads "the default (error) response was removed". Each fix has a test that fails on the script as it was. Not done here, and noted for later: a request field that gains an `items` or `additionalProperties` schema where it had none (a narrowing) is not yet reported, and a response field whose `additionalProperties` schema is removed is not either. *Follow-up ([issue #157](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/157), from the review of PR #156):* two messages made clearer. (1) When a sign-in method keeps its name but its definition in `components.securitySchemes` (the spec's list of sign-in methods) changes, the failure now says so, naming the method and giving its v1 and new definition, for example "the definition of the sign-in method platformKey changed ... (v1: scheme=bearer type=http; now: in=header name=X-Key type=apiKey)". Before, it said the operation "now needs platformKey", which read as no change, and it also printed false "looser ... now accepted" notes for the same routes; those are no longer printed. The redefinition is reported once per method and operation, and anything else stricter on the same operation (such as a new scope on a second method) is reported beside it. A looser note is left out only where the operation already accepted the redefined method, by name, in v1; an operation that starts accepting a redefined method it did not accept in v1 still gets its note (found by the independent review of PR #159). (2) In GitHub Actions (where the environment variable `GITHUB_ACTIONS` is `true`), each "Note:" line about a looser sign-in is also written as a `::warning` line, GitHub's way for a step to raise a warning, titled "Looser sign-in on the partner API", so it shows on the pull request's checks page and not only inside a green log. Local runs print the plain note only. The exit codes are unchanged. Each has a test that fails on the script as it was.
6. **Routine. A version and changelog rule, proposed.** A `CHANGELOG.md` for the public API and the client (kept by hand in each PR that changes them, starting from the history in `docs/public-api.md`), and a written proposal: semantic versioning for the client, the spec's `info.version` raised with it, and which change raises which part. Docs only; the owner can amend it before item 12 publishes anything.
7. **Routine. A runnable example.** A small `examples/public-api-quickstart` in the workspace that uses `@eunomia/client` through `workspace:*` and is type-checked in CI, so an example can never fall behind the client. Can reuse the end-to-end test's setup.
8. **Routine. A rendered API reference.** Make an HTML reference page from the spec in CI with a free, pinned tool and keep it as a run artefact (nothing published), or serve the spec read-only from the API. Whether to put a reference page on a public website is part of item 12.
9. **Routine. A clean-install check.** A script, run in CI, that starts from a fresh checkout, installs with `--frozen-lockfile`, builds, starts the API on its own throwaway database, waits for `/ready`, makes a platform key and a grant, and runs the item 7 example. This repeats section 2 on every pull request.
10. **Routine. An upgrade check and an upgrade guide.** A script that starts the previous tagged release on a throwaway database, writes some data through the public API, stops it, starts the new release on the same database and checks the data still reads and new writes work; plus one `docs/upgrading.md` that gathers section 1.5's notes in order. Needs a previous release to compare with, so it starts from the `baseline-2026-12-09` tag until real releases exist. The policy audit log's own upgrade (`policy-audit:migrate`) is only linked, not changed.
11. **Owner decision. Supported targets.** Which operating systems, Node.js and PostgreSQL versions, and hosting methods (container platform, a private server) the product promises. It defines "on supported targets" in the acceptance criterion, and the hosting part depends on [doc 18](18-e10-deployment-inventory.md)'s item 9 (deployment target).
12. **Owner decision. A licence.** Choose the licence for the repository, the client and the design tokens (for example a permissive licence for the client only, the rest closed), then add `LICENSE` files and `license` fields. A legal and business choice; it must sit with the third-party licences in the SBOM (section 1.3).
13. **Owner decision. Publish the client.** After item 12: which registry (npm's public registry or GitHub Packages), who owns the `@eunomia` name there (a brand choice; the scope may need registering), the first public version number, and publishing from CI with provenance (a signed record of which commit and workflow built the package). A public npm package is free; a private registry or organisation plan may cost money.
14. **Owner decision. Publish images.** Pushing the images to a registry and giving them versions a customer can pull. Owned by E10: [doc 18](18-e10-deployment-inventory.md), items 9 and 10; only pointed to here.
15. **Owner decision. The support period for an old API version.** How long `/public/v1` keeps running after a `/public/v2` ships: `docs/public-api.md` leaves it as "a contract term, owner to set". The changelog (item 6) and compatibility test (item 5) need it only once a v2 exists.

Out of scope for E12: changing the evaluation gate, the policy audit log or the classifier ladder to make them easier to package (doc 13 owner-review areas), and any new verification, policy reasoning or assurance features (doc 09, reserved).

## 5. Checks run for this document

- The getting-started trial in section 2, in its own fresh worktree, with its own throwaway PostgreSQL (stopped afterwards); the shared database on port 5433 was not touched.
- `pnpm pack` and `pnpm publish --dry-run` for `@eunomia/client` (section 2.4); nothing was uploaded.
- A search for licence and changelog files, and each `package.json`'s `private`, `license`, `version`, entry point and `files` fields (sections 1.1, 1.3, 1.4).
- `pnpm format:check`, `node scripts/check-secrets.mjs` and `pnpm eval:manifest --check` in `eunomia/` before committing.
