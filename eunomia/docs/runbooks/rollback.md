# Runbook: roll back a Eunomia release

A **runbook** is a step-by-step procedure to follow under pressure, written in advance. This one covers **rollback**: putting the previous working release back after a new one goes wrong, so customers get the old, known-good behaviour while the problem is fixed.

Part of E10, production deployment ([issue #11](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/11)), item 7 of section 4 in [18-e10-deployment-inventory.md](../industrialisation/18-e10-deployment-inventory.md) ("doc 18" below). **No deployment target exists yet** (doc 18, item 9, an owner decision), so the steps are written for any container platform, with one worked example for the local `docker compose` demo. Steps for Azure Container Apps are marked "to fill in".

Words used here:

- **Release**: one build of the code, named by its git **commit** id (the 40-character fingerprint git gives every saved change, for example from `git rev-parse HEAD`).
- **Image**: the packaged app built from a Dockerfile. **Container**: a running copy of an image. **Tag**: a name for an image, after the colon (`eunomia-api:<commit>`).
- **Migration**: a change to the database's tables that a release makes when it starts (a new table, a new column).
- **Policy audit chain**: the tamper-evident log of every policy decision. Each entry carries a fingerprint (hash) of the one before it, so a removed or changed entry shows.

Placeholders in angle brackets (`<previous-commit>`, `<current-commit>`, `<trace-id>`, `<token>`, `<anchor-file>`) are the values you fill in. Everything else is a real command, checked against the code on 14 December 2026 (see [How this runbook was checked](#how-this-runbook-was-checked)).

## 1. Which release is running?

Every image carries its commit in three places, since doc 18 item 4 (section 4.3):

| Where | What it holds | Set by |
|-------|---------------|--------|
| The image **tag** | `eunomia-api:<commit>` and `eunomia-web:<commit>` | CI's build steps in [`eunomia-pr.yml`](../../../.github/workflows/eunomia-pr.yml). (CI only builds images today; nothing is pushed to a registry yet.) |
| **`EUNOMIA_RELEASE`**, a setting inside the API image | the commit, or `dev` when the build was not given one | the `EUNOMIA_RELEASE` build argument in [`apps/api/Dockerfile`](../../apps/api/Dockerfile) |
| **OCI labels**: standard name=value notes stored in the image. OCI is the Open Container Initiative, the shared standard for container images, which names these labels so registries and scanners can find them | `org.opencontainers.image.revision` (the commit), `org.opencontainers.image.source` (the repository) and `org.opencontainers.image.created` (build time) | both Dockerfiles |

`dev` means "commit unknown": that image cannot be tied to a release, so do not deploy it anywhere real.

The build-time label (`org.opencontainers.image.created`) is **empty in images built by the compose demo**: CI passes the build time as the `EUNOMIA_CREATED` build argument, but [`docker-compose.yml`](../../docker-compose.yml) does not. The commit label and `EUNOMIA_RELEASE` are set either way.

**From a running system** (here with the compose demo; on another platform, run the same `node -e` command inside the API container):

```sh
cd eunomia
# The setting the running API reads:
docker compose exec api node -e "console.log(process.env.EUNOMIA_RELEASE)"
# The labels of the containers actually running (a container shows its image's labels):
docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' $(docker compose ps -q api) $(docker compose ps -q web)
```

**From a trace** (the record of one answered turn):

- **Langfuse** (the tracing tool, when configured): every turn's trace has Langfuse's own `release` field and a `release` entry in its metadata, both set from `EUNOMIA_RELEASE` in [`trace/langfuse-telemetry.ts`](../../apps/api/src/trace/langfuse-telemetry.ts), so traces can be filtered by release.
- **The conversation history in PostgreSQL**: each turn sent with a `conversationId` (a UUID, a standard random id such as `6f1c2b3a-1d2e-4f5a-8b9c-0d1e2f3a4b5c`, which the web app makes once per conversation) is stored with its context, including `versions.release` ([`trace/run-context.ts`](../../apps/api/src/trace/run-context.ts), [`trace/versions.ts`](../../apps/api/src/trace/versions.ts)). With `EUNOMIA_DATABASE_URL` set to the database address:

  ```sh
  psql "$EUNOMIA_DATABASE_URL" -Atc "select context->'versions'->>'release' from conversation_turns where trace_id = '<trace-id>'"
  ```

  A turn sent without a `conversationId` is not stored there, so this query cannot find it; the smoke turn in section 5 sends one for that reason. The trace id is in each chat reply's `traceId` field and its `x-trace-id` header.

  The same context has a `commit` field; in an image it is empty (there is no git inside the image) unless `EUNOMIA_GIT_COMMIT` is set, so use `versions.release`.

## 2. Before every release: keep the way back open

A rollback is only as good as what was kept. Before deploying a new release:

1. **Keep the current image.** Note the running release (section 1) and make sure its image is still stored under its commit tag (in the registry, or locally for compose). Never deploy over the only copy.
2. **Check the database rule** (section 4) for every migration in the new release.
3. **Anchor the policy audit chain** when it is kept in PostgreSQL: this writes the chain's current length and newest fingerprint to a file, so after a rollback you can prove nothing before that point was changed or cut. From `eunomia/` on a machine with a checkout and access to the database:

   ```sh
   pnpm --filter @eunomia/api policy-audit:db anchor --anchor <anchor-file>
   ```

   **Give `<anchor-file>` as an absolute path** (starting with `/`). `pnpm --filter` runs the command from `apps/api`, so a relative path is read from there, not from where you typed it. Keep `<anchor-file>` somewhere whoever can change the database cannot (another machine, storage that cannot be overwritten, or a copy pasted into the release record). Details in the README, "Action policy matrix".

## 3. Put the previous image back

The same steps on any platform:

1. **Decide and record** (section 7): who decided, why, and which release you go back to (`<previous-commit>`, the last release that passed the checks in section 5).
2. **Check the database rule** (section 4): the previous release must still work with today's tables. If the release you are leaving changed tables in a way that breaks the release before it, stop: a plain rollback is not safe, and the fix is a new release instead (section 6).
3. **Point the platform at the previous image**, API and web together, both at `<previous-commit>`. Roll back both even if only one looks wrong: they are built and checked as a pair.
4. **Let the platform stop the old containers gracefully.** A platform stops a container by sending it `SIGTERM`, the operating system's "please stop" message, and forces it to stop after a grace period. The API needs up to 28 seconds to finish running requests and release its database lock (doc 18, item 6); give it the 30-second stop time the compose file uses (`stop_grace_period`).
5. **Run the checks in section 5.**

**Installation files go back with the image.** `clients/` is part of the API image and read-only in it, so the previous image brings back its own `instance.json`, `tools.json` and corpus. The API reads `instance.json` once, when first needed, so an edit to it on a running server (for example on a machine running from a checkout) is seen only after an API restart; `theme.json`, `logo.json` and the test profiles file are still read on every request ([doc 21](../industrialisation/21-e11-throughput-profile.md), section 4, item 1).

### Worked example: docker compose

The local demo in [`docker-compose.yml`](../../docker-compose.yml) names its images `eunomia-api` and `eunomia-web` (compose's project name, `eunomia`, plus the service). Compose always runs the image with that name, so the way back is to keep each release's image under its commit tag as well.

**Deploying a release** (once per release, so a copy is kept):

```sh
cd eunomia
git switch --detach <current-commit>
EUNOMIA_RELEASE=$(git rev-parse HEAD) docker compose build
docker tag eunomia-api eunomia-api:$(git rev-parse HEAD)
docker tag eunomia-web eunomia-web:$(git rev-parse HEAD)
docker compose up -d --no-build --wait
```

`--wait` returns only when both containers report healthy (the compose file's health checks on `/health` and `/chat`).

**Rolling back**: name the kept images again, then start them. Compose sees the image changed and replaces the containers, stopping the old ones gracefully:

```sh
docker tag eunomia-api:<previous-commit> eunomia-api
docker tag eunomia-web:<previous-commit> eunomia-web
docker compose up -d --no-build --wait
```

**If the previous image was not kept**, rebuild it from git. This is a second-best: the base image and the packages are pinned (by digest and lockfile), but a rebuild is not guaranteed to be byte-for-byte the image that ran before.

```sh
git switch --detach <previous-commit>
EUNOMIA_RELEASE=$(git rev-parse HEAD) docker compose up --build -d --wait
```

**The demo keeps its data inside the API container** (file stores in `apps/api/data`, no volume and no database), so replacing the container starts with empty history and an empty audit log. That is fine for a rehearsal of the image swap; the database rule in section 4 matters only where data lives in PostgreSQL.

### Azure Container Apps

**To fill in once the target is chosen (doc 18 item 9, owner decision).** It needs: the registry the images are pushed to, how a revision (one deployed version of a container app) is pinned to `<previous-commit>`, and how traffic is moved back to it.

## 4. The database rule: a release must work with the tables of the release after it

Rolling back changes the code, **not the database**. After a rollback, the previous release runs on the tables the newer release left behind. So every release must keep its migrations safe for the release before it:

- **Add, never drop or rename, in one release.** A new table or column is invisible to older code. A dropped or renamed one breaks it.
- **A new column must allow the older release's inserts.** Older code does not know the column, so it must be nullable or have a default. Example: `partner_id text not null default 'legacy'` in [`platform/postgres-keys.ts`](../../apps/api/src/platform/postgres-keys.ts).
- **Relaxing a rule is allowed, with care.** `alter table customer_goals alter column from_trace_id drop not null` ([`goals/postgres-goal-store.ts`](../../apps/api/src/goals/postgres-goal-store.ts)) lets newer code write an empty value; check that the older code can read rows that have one.

**Expand, then contract.** To remove or rename something, split it over releases, each safe to roll back from:

1. **Expand** (release N): add the new column or table. Write to both old and new; keep reading the old.
2. **Move** (release N+1): copy the old data to the new place; read the new. Keep writing the old too, because release N, the one you would roll back to, still reads it.
3. **Stop writing** (release N+2): write only the new place. The old column stays: release N+1, the one you would roll back to now, still writes it, and a rollback must find it there.
4. **Drop** (release N+3 or later): remove the old column, but only when **no release that could be rolled back to still reads or writes it**. With one release kept to go back to, that is N+3 at the earliest; if you keep more, wait until the oldest of them no longer touches it.

Stopping the writes and dropping the column are never in the same release.

**How migrations actually run today.** There is no migration tool and no numbered list. Each PostgreSQL store holds its own "create table if not exists" and "add column if not exists" statements (the `*_SCHEMA` text in each `postgres-*.ts` file under [`apps/api/src`](../../apps/api/src)) and runs them the first time the store is used, through `runMigration` in [`shared/postgres-migrate.ts`](../../apps/api/src/shared/postgres-migrate.ts). That sends a store's statements as one transaction that first takes a PostgreSQL **advisory lock** (a lock on an agreed number, `MIGRATION_LOCK`, 4242007), so two servers starting at once do not collide. Most statements say "if not exists", so running them again is harmless.

**Two migrations are one-off and fill in data, so they are not harmless to roll back across.** They run as a conditional block (`do $$ ... $$`) that acts only the first time:

- `platform_writes.partner_id` in [`writes/postgres-write-repository.ts`](../../apps/api/src/writes/postgres-write-repository.ts): adds the column only if it is missing, and fills it once for the rows already there, from the conversation each write came from.
- the `partner_customers` table in [`platform/postgres-customer-grants.ts`](../../apps/api/src/platform/postgres-customer-grants.ts): created only if missing, then filled once from `public_conversations`.

If you roll back to a release from before one of these, the older release keeps writing rows without them (writes with no `partner_id`, partner conversations with no `partner_customers` grant). When you later roll forward again, the column or table already exists, so the block does nothing and **those in-between rows are never filled**. A write with no partner is hidden from every partner (safe, but missing); a customer with no grant cannot be reached by that partner. What to do: avoid rolling back across these two releases; if you must, write down the time window in the record (section 7), and before rolling forward again, have the fix for those rows reviewed as its own change (a new release or a reviewed one-off statement), never typed by hand during the incident. Any future migration that fills in data once has the same problem: say so in its pull request. Every change so far only adds or relaxes (doc 18, section 1.5). **Nothing enforces the rule**: it rests on review. There are **no down-migrations** (steps that undo a migration): a rollback leaves the newer tables in place, which is what the rule makes safe.

The file-based policy audit log has its own one-off upgrade, `pnpm --filter @eunomia/api policy-audit:migrate` ([`policy-audit/migrate.ts`](../../apps/api/src/policy-audit/migrate.ts)). It is not part of a rollback.

## 5. Checks after a rollback

Run these in order. Stop and escalate (section 7) on the first failure. Examples use the compose demo's address, `http://localhost:8787`.

**1. The right release is running.** Section 1: `EUNOMIA_RELEASE` and the labels both show `<previous-commit>`.

**2. Liveness**, `GET /health` ([`server.ts`](../../apps/api/src/server.ts)): the process is up.

```sh
curl -sS http://localhost:8787/health
```

Expect `{"status":"ok"}`. It says nothing about whether the API can serve.

**3. Readiness**, `GET /ready` (same file, with [`shared/readiness.ts`](../../apps/api/src/shared/readiness.ts)): can it serve turns safely?

```sh
curl -sS -w ' %{http_code}\n' http://localhost:8787/ready
```

Expect HTTP 200 and `"ready":true`. Any check not starting with `ok` makes it 503 (service unavailable):

| `checks` entry | What it means |
|----------------|---------------|
| `auditStore` | The policy audit log can be used. `ok (database)` when it is in PostgreSQL, `ok` for a file. No audit, no turn. |
| `approvalStore` | Where approvals of risky actions are kept can be used. |
| `traceStore` | Where traces are kept can be used. |
| `identity` | The sign-in setup loaded (the API refuses to start without it, so this is always `ok`). |
| `accountData` | A real read of the account data answered. |
| `serverLock` | Shown **only when it fails**: the API server lock (below) is lost; the API is retrying it and refuses public API requests meanwhile. |

Database results are kept for 30 seconds (a failure for 5), so wait that long before reading a change. The `dependencies` part (Langfuse, OpenAI, Ollama, the review queue, the goal store, quality alerts) is optional: it can show `degraded` or `not configured` without failing readiness, but note anything degraded in the record.

**4. The policy audit chain is unbroken.** With the log in PostgreSQL (`EUNOMIA_DATABASE_URL` set), from `eunomia/`:

```sh
pnpm --filter @eunomia/api policy-audit:db verify
pnpm --filter @eunomia/api policy-audit:db verify-anchor --anchor <anchor-file>
```

`verify` walks the chain and names the first broken entry (`"brokenAt": null` means none). `verify-anchor` also proves the chain still holds everything up to the anchor taken in section 2. Exit code 0 passes, 1 fails, 2 is a command or connection error ([`policy-audit/database-audit-cli.ts`](../../apps/api/src/policy-audit/database-audit-cli.ts)).

With the log in a file (the compose demo), run the file check inside the API container, after the smoke turn below has written to it (a fresh container has no log yet, which the check treats as a failure):

```sh
docker compose exec api node --import tsx src/policy-audit/verify.ts
```

(Inside the container, call the script with `node --import tsx`, as CI's release-stamp check does, rather than `pnpm`.) The file check is [`policy-audit/verify.ts`](../../apps/api/src/policy-audit/verify.ts) (`pnpm --filter @eunomia/api policy-audit:verify` from a checkout); it reads `apps/api/data/policy-audit.jsonl` unless `EUNOMIA_POLICY_AUDIT_PATH` says otherwise.

**5. The API server lock is held.** Each API server holds a shared PostgreSQL advisory lock on number 4242008 (`API_PRESENCE_LOCK` in [`shared/postgres-api-presence.ts`](../../apps/api/src/shared/postgres-api-presence.ts)) for as long as it runs, so maintenance commands can tell whether any server is running. `/ready` already fails if this server lost it. To count the servers holding it:

```sh
psql "$EUNOMIA_DATABASE_URL" -Atc "select count(*) from pg_locks where locktype = 'advisory' and objid = 4242008 and granted"
```

Expect the number of API containers you run. More means an old container is still running; none means no server holds it. Only releases that have this lock take it: if you roll back to one older than it, that server will not show here (see `move-legacy` in section 6).

**6. A smoke turn**: one real question through the whole path (sign-in, policy, tool, reply, trace, audit). It sends a new `conversationId` (a UUID, made here by Node), so that with a database the turn is stored and its release can be read with the query in section 1. With the compose demo's published token:

```sh
curl -sS -X POST http://localhost:8787/v1/chat \
  -H "Authorization: Bearer demo-customer-001" \
  -H "Content-Type: application/json" \
  -d "{\"message\":\"what is my balance\",\"conversationId\":\"$(node -e 'console.log(crypto.randomUUID())')\"}"
```

Expect HTTP 200 with a `reply` and `"outcome":"reply_served"`. Take the `traceId` from the reply and run the section 1 query with it: it should show `<previous-commit>`. (The compose demo has no database, so there the query does not apply.) On a real deployment, use a test customer's `<token>`, never a real customer's. Then repeat check 4: the chain should have one more entry and still verify.

## 6. Never do this

- **Never delete or recreate the database**, or its volume, to "start clean": it holds the audit log, approvals, traces and conversations. For the local database that means never `docker compose -p eunomia-db -f postgres/docker-compose.yml down -v` (`-v` deletes the data volume; `pnpm db:down` keeps it).
- **Never run a down-migration or hand-written `drop`, `rename` or `delete`** to make the database "match" the older release. There are no down-migrations; the rule in section 4 is what makes the older release work on the newer tables.
- **Never edit, delete or "repair" policy audit entries**, in the table or the file. A broken chain is evidence: record it and escalate.
- **Never run `policy-audit:migrate --no-backup`** during an incident.
- **Never deploy an image stamped `dev`**, or one built from uncommitted local changes: it cannot be tied to a release.
- **Never set `NODE_ENV=development`** (or the `EUNOMIA_ALLOW_*` escape settings) on a real deployment to make a release start: they turn off the production safety checks (doc 18, section 1.3).
- **Never run `platform-key move-legacy`** while a release older than the server lock might be running: it cannot see those servers ([public-api.md](../public-api.md)).
- **Never roll back only the web or only the API.** Roll back both to the same commit.

## 7. Who decides, and how to record it

**Who decides.** Rolling back is a release decision, so it belongs to whoever approves releases ([10-release-readiness.md](../industrialisation/10-release-readiness.md): "human release approval"; today the repository owner). The evaluation tools can recommend it (`rollbackRecommended` in [evals-operator-playbook.md](../evals-operator-playbook.md)); a person decides. **Proposed, for the owner to confirm:** if that person cannot be reached and the release is doing harm now (wrong answers served, the audit log not written, `/ready` failing), whoever is on duty may roll back first and tell them at once.

**How to record it.** Until a deployment exists, as a comment on [issue #11](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/11), or in its own issue linked from there, with:

- when (UTC), who decided and who carried it out;
- why: what went wrong, with trace ids or alerts;
- from `<current-commit>` to `<previous-commit>`, with the image digests (the fingerprint of the exact image) where a registry gives them;
- whether the anchor was taken (section 2), and its contents;
- each check in section 5, with its output or exit code;
- what happens next: the fix and how it will be tested before release.

## How this runbook was checked

On 14 December 2026, in this workspace:

- **Against a local PostgreSQL 16 database, without Docker**, the API was started from this branch with the image's start command and `EUNOMIA_RELEASE` set, then: `/health` answered `{"status":"ok"}`; `/ready` answered 200 with every check `ok (database)` or `ok`; the smoke turn answered 200; the `psql` query in section 1 returned the release for that turn's trace id; `pnpm --filter @eunomia/api policy-audit:db verify` and `node --import tsx src/policy-audit/database-audit-cli.ts verify` (from `apps/api`) both exited 0 with `"brokenAt": null`; the lock query counted 1. After ending the lock's database session by hand, `/ready` answered 503 with the `serverLock` entry above, and 200 again a few seconds later once the lock was taken back. `SIGTERM` (the "please stop" signal) closed the server gracefully.
- **A source-level rollback**: the API from an earlier commit on this branch (`2ba1b0e`, PR #104) was then started on the same database, with its own commit as `EUNOMIA_RELEASE`. `/ready` 200, a smoke turn 200, the second turn stored with the older release, and the chain verified with 2 entries.
- **The compose steps' Docker commands** (`docker compose build`, `docker tag`, `docker compose up -d --no-build --wait`, `docker inspect` of the revision label, `docker compose exec`) were run with a tiny stand-in image under the same names, because Docker Hub is refused here and the real images cannot be built (doc 18, section 2.3): tagging the kept image back and running `up` replaced the container with the older one, and the label and setting read back the older commit. **The real images have not been rolled back with these steps yet**; that rehearsal, and a rollback on a real environment, are doc 18 item 10.
- After the review: the smoke turn exactly as in section 5 answered `reply_served`, and the section 1 query with its `traceId` returned the release that was set; `policy-audit:db anchor` then `verify-anchor` with an absolute `--anchor` path exited 0; with a relative path the anchor was written under `apps/api`.
- `node --import tsx src/policy-audit/verify.ts --allow-missing` ran from `apps/api` and exited 0 (the in-container form of the file check, without `--allow-missing`, was not run: no real image).
