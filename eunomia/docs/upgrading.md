# Upgrading Eunomia

How to move a running Eunomia installation to a newer version and keep its data. It gathers, in the order you need them, the upgrade notes that were spread over [`docs/public-api.md`](public-api.md), the [`CHANGELOG.md`](../CHANGELOG.md), the [README](../README.md) and the [rollback runbook](runbooks/rollback.md). Those pages still hold the detail; this one says what to do and when.

Part of E12, product packaging ([doc 22](industrialisation/22-e12-packaging-inventory.md), section 4, item 10). Nothing has been released yet: every package is still `0.1.0`, so "a version" below means a commit (the 40-character id git gives every saved change).

Words used here:

- **Upgrade**: replacing the running version with a newer one while keeping its data.
- **Migration**: a change to the database's tables that a version makes when it starts. In Eunomia there is no separate migration tool: each PostgreSQL store runs its own "create table if not exists" and "add column if not exists" statements at start-up ([rollback runbook, section 4](runbooks/rollback.md)). So far they only add tables and columns; two of them also fill in data once (below).
- **Partner API**: `/public/v1`, the API a partner's own server calls with a platform key ([`docs/public-api.md`](public-api.md)).
- **Rolling deploy**: replacing servers one at a time while the others keep serving. **Not allowed** for the upgrades below.

## 1. Before you start

1. **Read the changelog's "Read before upgrading" list** in [`CHANGELOG.md`](../CHANGELOG.md), under **Unreleased** (or the version you are moving to). Each line there is something an operator must act on: for example, production now refuses to start without `EUNOMIA_DATABASE_URL`, and needs a sign-in setting and `EUNOMIA_ALLOWED_ORIGINS`.
2. **Check that partners' code keeps working.** `pnpm api:compat` compares the partner API's specification with the frozen `/public/v1` one ([`docs/api-baselines/`](api-baselines/README.md)) and fails on anything that would break a partner's existing code. "Eunomia checks" runs it on every pull request, so a version on `industrialisation/eunomia` has passed it.
3. **Try the upgrade on a throwaway database first.** From the newer version's `eunomia/` folder, after `pnpm install --frozen-lockfile`:

   ```sh
   pnpm upgrade:check --from <the commit you run today>
   ```

   It installs your current version in a separate checkout, writes conversations through the partner API on a throwaway PostgreSQL, then starts the newer version on the same database and checks that the data still reads, the same message still gets its stored reply, and new messages are served (section 5). Without `--from` it starts from the E00 baseline of 9 December 2026 (E00 is the audit and baseline workstream; its baseline is the commit recorded in [doc 12](industrialisation/12-e00-baseline-gates.md), the starting point of the industrialisation work).
4. **Rename old settings.** Every `JEVES_*` setting is now `EUNOMIA_*`, and the API stops at start-up if it finds an old name. `node scripts/migrate-env-names.mjs --dry-run`, then without `--dry-run`, renames them in local `.env` files ([README, "Renamed from Jeves"](../README.md)). On a server, rename them where its settings are kept.
5. **Back up the database** with your platform's usual backup (for example `pg_dump`). Rolling back puts the old code back, not the old database ([rollback runbook](runbooks/rollback.md)).

## 2. Stop every old server, then start the new ones

**Stop every API server on the older version before the first new one starts.** Do not do a rolling deploy. Four changes need this:

- A server from before partners owned their data ignores which partner owns a conversation, and would let one partner's key reach another's until it is replaced ([`docs/public-api.md`, the last "Upgrading" note](public-api.md#customers-a-partner-may-act-for)).
- A server from before [issue #47](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/47) ("Scope partner write requests to the partner's key") records new write cards with no partner, so the partner whose conversation showed the card would then get `404` for it ("Upgrading (#47)" in the same section).
- Servers from before the server lock (a PostgreSQL advisory lock each API server holds while it runs) hold no lock, so `move-legacy` (section 4) cannot see them.
- A server from before approved actions were claimed (the "approvals: an approved action runs once" change in [`CHANGELOG.md`](../CHANGELOG.md)) runs an approved action before it writes anything, so beside a new server the same action could still run twice. A new server leaves a request it has claimed as `executing`, which an old server does not run.

Then start the new servers. The first one to start makes the database changes once, while holding a lock, so two servers starting together do not collide.

## 3. What the first start changes

All of this happens by itself on the first start (of a server, or of the `platform-key` tool) on the new version:

- **New tables and columns** are added. Nothing is dropped or renamed.
- **The database is recorded as this installation's.** Before anything else, the server writes its installation id into the new one-row table `installation_record` (section 7). A database from before this change has no record, so the first start after the upgrade writes one; nothing else is needed for an installation that keeps its name. From then on a server with another id refuses to start on this database.
- **Customer grants.** The `partner_customers` table (which customers each partner may act for) is made, and every partner is granted every customer it already has a conversation with: `legacy`, and any partner already named. Customers that are new after the upgrade need `platform-key grant-customer`. ("Upgrading." in [Customers a partner may act for](public-api.md#customers-a-partner-may-act-for).)
- **Write cards get a partner.** The `platform_writes` table gets a `partner_id` column once. A write already there takes the partner of the conversation whose turn showed its card, where that link exists; every other existing write has no partner and only the customer's own web chat can still use it ("Upgrading (#47)").

**`legacy`** is the partner name given to every key and conversation made before partners existed.

## 4. After the first start

1. **Check `/ready`** on each server: it must say `"ready": true`, with the audit, approval and trace stores "ok (database)".
2. **Review each partner's customers.** For every partner, and `legacy`:

   ```sh
   pnpm --filter @eunomia/api platform-key list-customers --partner=<partner id>
   ```

   and `revoke-customer` any customer you did not expect. The one-time grant gave each partner every customer named in its existing conversations, without asking whether it should have had them; a line marked `also granted to:` is the first place to look ([`docs/public-api.md`](public-api.md#customers-a-partner-may-act-for), "After upgrading, review each partner's customers").
3. **Name the first real partner, once, if you have only `legacy`.** Stop every API server, then run `pnpm --filter @eunomia/api platform-key move-legacy --partner=<partner id>`, then start them again. It hands every `legacy` key, conversation, write and grant to that partner in one transaction ("Moving existing data off `legacy`" in the same section).
4. **Reload open chat and staff pages.** A chat page opened before the upgrade reads the new approval status `executing` as finished and stops watching the request, so the customer is not shown the outcome. Ask customers and staff to reload any chat page, and any staff page (`/admin`), that was open during the upgrade (the [`CHANGELOG.md`](../CHANGELOG.md) note on `executing`). A reload does not bring back the outcome of an approval that was still waiting: the reloaded page no longer follows that request. Staff can check it in the reviewer queue on `/admin` while it still waits for a decision, and with the [runbook for an approval stuck in "executing"](runbooks/approval-stuck-executing.md) if it stays `executing`.
5. **Records kept in files stay in those files.** An installation that ran **without** `EUNOMIA_DATABASE_URL` kept approvals, traces and the policy audit log in files under `apps/api/data/`. With a database set they were already in PostgreSQL, the E00 baseline included (the upgrade check found them there). When such a file-only installation moves to a database, the new version does **not** import the old files. Keep them as your record of that period. The file-based policy audit log has its own one-off upgrade, `pnpm --filter @eunomia/api policy-audit:migrate` (it upgrades the file's own format; see its file, [`apps/api/src/policy-audit/migrate.ts`](../apps/api/src/policy-audit/migrate.ts)). That is a [doc 13 owner-review area](industrialisation/13-e01-extraction-plan.md#areas-that-need-an-owner-review-first), so it is only linked here.

## 5. The upgrade check (`pnpm upgrade:check`)

`scripts/upgrade-check.mjs` does section 1, step 3 on a throwaway database, offline:

1. Refuses to run with a model key set, and passes none of your shell's database settings on, so it can never spend money or reach the shared development database.
2. Makes a fresh checkout of the older version (`--from`, default the E00 baseline commit `12a5548`; if your clone does not have it, it is fetched from GitHub: only that commit in a shallow clone such as CI's, a normal fetch in a full clone, so a full clone is never made shallow), and installs it with `pnpm install --frozen-lockfile`. The older API runs from source, so nothing is built.
3. Starts a throwaway PostgreSQL and the older API on it ([`scripts/offline-harness.mjs`](../scripts/offline-harness.mjs), shared with the load, fault and clean-install checks; each API it starts listens on 127.0.0.1, this machine's own loopback address, only, so other machines cannot reach it while the check runs), makes a platform key with the **older** `platform-key create`, and through the partner API starts conversation A with one message (a savings question, answered offline) and starts and finishes conversation B. It keeps what it reads back. How it makes the key depends on what the older version's key tool can do, which it reads from that version's `apps/api/src/scripts/platform-key.ts`:
   - **from before partners** (the E00 baseline): a key with a name only; the upgrade gives it to `legacy`;
   - **with partners but no customer grants**: a key for the partner `upgrade-check-partner`;
   - **with partners and customer grants** (for example `3795135`, the commit that merged pull request #204 into `industrialisation/eunomia` on 23 December 2026): a key for `upgrade-check-partner`, then `grant-customer` for the demo customer before the first write, because that version refuses a customer the partner was not granted.
4. Stops the older API, writes down every table and column, how many rows each table holds and every row's primary key (the column or columns that name one row), and whether the partner already holds the customer's grant, and starts **this** workspace's API on the same database.
5. Checks:
   - `/ready` says ready, with the stores in the database;
   - straight after that start, before the check writes anything new, no table holds fewer rows and no row the older version wrote is missing (found by its primary key). This comes first because the check's own new messages add rows (traces, turns, replies kept for retries) that could hide a lost one in a count: one trace lost and two new ones looks like growth. It is checked again at the end. The rate limiter's rows (`rate_limit_hits`, `rate_limit_windows`) are only counted, because the API deletes them by design once they leave the one-minute window;
   - the older key still signs in, and A and B read back with every field the older version returned, unchanged (new fields may be added);
   - the same message sent again returns the stored reply, marked `idempotent-replayed: true`, and the turn does not run twice;
   - a new message in A, and a new conversation C with a message, are served (C proves the key's partner is still allowed the customer);
   - `platform-key list-customers --partner=<the key's partner>` (the **new** tool) lists that customer, for the right reason. From a version without customer grants, the grant must be one the upgrade made once, when it created the `partner_customers` table (section 3), for `legacy` or for `upgrade-check-partner`; the check fails if that table already existed, because then the one-time grant was not tested. From a version with grants, the grant must be the one the older version recorded, kept;
   - no table or column has gone or changed type (added ones are listed), and at the end, too, no table holds fewer rows and no older row is missing (the turns, traces, policy audit log and replies kept for retries are all in the database at the baseline, so this covers them too).

   Each check runs even if one before it failed, so one run names every problem it finds.
6. Prints each step's time, then stops the API and the database and removes the checkout, on success, failure or Ctrl+C, and only then says whether the check passed (exit code 0), or lists every problem it found (exit code 1).

Run once on the two-core workspace machine (Node.js 22.23.5, PostgreSQL 16.15, pnpm's store already filled), from `12a5548` to the head of `industrialisation/eunomia` on 23 December 2026: 6 to 10 seconds in all (two runs), and it passed. After the follow-up to the review of [pull request #218](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/218) (the merge of `industrialisation/eunomia` into `main`), it also passed from `3795135` (partners and grants: the grant was kept), and a trace deleted by hand between the two starts made it fail straight after the upgrade, although by the end the check's own messages had taken the trace count from 1 to 2. The new version added five tables (`approvals`, `dependency_breakers`, `partner_customers`, `rate_limit_hits`, `rate_limit_windows`) and two columns (`platform_keys.partner_id`, `public_conversations.partner_id`), and dropped or changed nothing. Two deliberate breaks, made by hand between the two starts for one run only (dropping `public_conversations.metadata` and changing a stored reply), each made it fail with exit code 1 and name the column and the changed reply.

It needs git, pnpm, network access to the package registry (for the older install) and to GitHub (only if the older commit must be fetched), and PostgreSQL's server programs (`initdb` and `pg_ctl`). No Docker. "This version" is your workspace as it is on disk, uncommitted changes included; the run says so in a note, and its summary then reads "upgraded to <commit> plus uncommitted changes". After a Ctrl+C or SIGTERM it starts nothing new: anything registered once the stop has begun is stopped at once. Its pure parts are tested in [`scripts/upgrade-check.test.mjs`](../scripts/upgrade-check.test.mjs), in `pnpm test`.

**Not covered.** It does not run in CI yet. It upgrades the partner API's data (keys, conversations, turns, replies kept for retries, grants); it does not write goals, approvals, write cards or the web chat's data through the older version, and it does not try a rollback. It starts from one older commit at a time, and until releases exist that is a commit, not a released version.

## 6. If it goes wrong

Follow the [rollback runbook](runbooks/rollback.md). It puts the previous release back on the tables the newer one left behind, which works because migrations only add; never run a hand-written `drop`, `rename` or `delete` to make the database "match" the older release. Its section 4 names the two one-off data fills above (grants, and the writes' partner) and what rolling back across them means.

## 7. The installation a database belongs to

Each PostgreSQL database belongs to one installation (E03, gap G8 of [doc 24](industrialisation/24-e03-tenant-isolation-inventory.md)). On its first start against a database, the API records its **installation id** in the table `installation_record` (one row: the id and when it was recorded). On every later start it compares: the same id carries on; another id stops the start with a message that names both ids and the settings, before the server changes or serves anything, so two installations given the same `EUNOMIA_DATABASE_URL` by mistake cannot read each other's data.

- **The id** is `EUNOMIA_INSTALLATION_ID` when set (1 to 100 letters, digits, `.`, `-`, `_` or `:`), otherwise the installation's name, `EUNOMIA_INSTALLATION` (default `eunomia`). Every copy of one installation must have the same id. Set `EUNOMIA_INSTALLATION_ID` when two copies of one installation must not share a database (a test copy and the live one), and set it **before** the first start on a new database: once a database is recorded, setting it to another value is refused like any other installation.
- **A database that cannot be reached** does not stop the start: the API waits and tries again (from half a second, doubling up to 30 seconds), logging each try, and starts listening once the check passes. The same goes for a refused or timed-out connection and a database that is still starting up.
- **A problem that waiting cannot fix stops the start at once**, exiting with code 1 and a plain message: a `EUNOMIA_DATABASE_URL` that cannot be read as a database address (for example a port that is not a number), a refused user name or password (PostgreSQL error class 28, authentication: every PostgreSQL error carries a five-character code, and those starting `28` are about logging in), or a database user without a permission the check needs, such as creating its table (PostgreSQL error `42501`, insufficient privilege). The message never shows the address or the password. Fix the setting or the database user, then start again.
- **Not checked:** file mode (no database), and the operator commands (`platform-key`, `erase-customer`, the policy audit commands), which do not start a server.
- **Handing a database to another installation on purpose** (for example renaming an installation, or setting `EUNOMIA_INSTALLATION_ID` on a database already recorded under the name): stop every API server on it, make sure the new installation really is meant to have all of this data, back the database up, then change the record with your PostgreSQL client and start the servers with the new id:

  ```sql
  update installation_record set installation_id = '<the new id>', recorded_at = now() where id = 1;
  ```

  Deleting the row instead makes the next server to start record its own id, whichever it is; prefer the `update`.

