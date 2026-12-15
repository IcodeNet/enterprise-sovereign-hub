/**
 * pnpm --filter @eunomia/api platform-key create --name=<who> --partner=<partner id> [--join-legacy] [--scope=runtime|config] [--days=<n>]
 * pnpm --filter @eunomia/api platform-key list
 * pnpm --filter @eunomia/api platform-key rotate --key=<id> [--overlap-hours=<n>]
 * pnpm --filter @eunomia/api platform-key revoke --key=<id>
 * pnpm --filter @eunomia/api platform-key move-legacy --partner=<partner id>
 * pnpm --filter @eunomia/api platform-key grant-customer --partner=<partner id> --customer=<customer id>
 * pnpm --filter @eunomia/api platform-key grant-customer --partner=<partner id> --from-conversations
 * pnpm --filter @eunomia/api platform-key revoke-customer --partner=<partner id> --customer=<customer id>
 * pnpm --filter @eunomia/api platform-key list-customers --partner=<partner id>
 *
 * --partner names the organisation the key acts for. Keys with different
 * partners cannot see each other's conversations; keys with the same partner
 * share them. Use a short stable id (for example "brookfield-council").
 *
 * A partner's keys may only name customers the partner has been allowed to
 * act for (issue #49, "partners share one customer namespace",
 * https://github.com/IcodeNet/enterprise-sovereign-hub/issues/49); any other customer id is answered 404,
 * as if it did not exist. grant-customer allows one; with
 * --from-conversations instead of --customer it allows every customer the
 * partner already has a conversation with (this also gives back any of those
 * that were revoked). revoke-customer takes one back from the next request
 * on, also for that customer's conversations already started, which then
 * read as missing to the partner. list-customers shows the partner's list,
 * marking customers other partners are granted too. Customer ids are printed
 * in double quotes, JSON-style, so spaces at their ends show (issue #61),
 * and every character outside printable ASCII as a \uXXXX escape, so an
 * invisible or look-alike character shows too (issue #67).
 * --customer is the platform's own customer id, exactly as its server sends
 * it in customer_id: used as given, not trimmed, case kept, 1 to 128
 * characters, no NUL. These three accept the partner "legacy" (an
 * installation that has not yet named its partner grants there).
 *
 * One customer id may be granted to several partners: each partner reaches
 * only its own conversations and the write cards shown in them (issue #47,
 * "scope partner write requests to the partner's key",
 * https://github.com/IcodeNet/enterprise-sovereign-hub/issues/47), never the
 * other's, nor one shown in the customer's own web chat.
 *
 * --partner also works as `--partner name`. "legacy" is refused unless
 * --join-legacy is given. move-legacy gives every key and conversation made
 * before partners existed (partner "legacy"), and the write cards shown in
 * those conversations, to the named partner, in one transaction, and with
 * them the customers the "legacy" partner is granted (since the upgrade that
 * added grants, every customer of its conversations, less any revoked since;
 * a revoked one stays revoked), so the partner keeps every customer it was
 * serving. Run it once when the first real partner is named. Stop every
 * API server first. The command first takes, exclusively, the lock that each
 * API server of this version holds (shared) for as long as it runs, so it
 * refuses while any such server is up, idle or not. It does NOT see servers
 * running a version from before this check: stop those by hand. It then locks
 * the four tables (waiting at most 15 seconds for each lock, or
 * EUNOMIA_MOVE_LEGACY_LOCK_TIMEOUT_MS), moves the rows and checks that no
 * "legacy" row is left. Exit code 2 means nothing was changed.
 *
 * The secret is printed once, by create and rotate, and cannot be read again.
 * Needs the database (EUNOMIA_DATABASE_URL): a key must survive a restart.
 * The one exception is --help (or -h): it prints the usage below and exits 0
 * without touching a database, so the commands can be read before one is set up.
 */
import pg from "pg";
import { API_PRESENCE_LOCK } from "../shared/postgres-api-presence.js";
import { newPlatformKey, parsePartnerId, rotateKey, type KeyScope } from "../platform/keys.js";
import { PostgresPlatformKeyStore } from "../platform/postgres-keys.js";
import { PostgresPublicConversationStore } from "../platform/postgres-conversations.js";
import { PostgresCustomerGrantStore } from "../platform/postgres-customer-grants.js";
import { PostgresWriteRepository } from "../writes/postgres-write-repository.js";
import {
  customerListLines,
  parseCustomerId,
  quoteCustomerId,
} from "../platform/customer-grants.js";

/** Printed by --help and -h. Kept in step with the comment at the top of this file. */
const PLATFORM_KEY_USAGE = `Usage: pnpm --filter @eunomia/api platform-key <command> [options]

Manages the platform keys a partner's server uses to call the public API
(/public/v1), and which customers each partner may act for.

Commands:
  create --name=<who> --partner=<partner id> [--join-legacy] [--scope=runtime|config] [--days=<n>]
      Make a key. Its secret is printed once and cannot be read again.
      --scope is runtime (the default; every public API route today needs it) or config.
      --days makes the key expire after that many days; without it, it never expires.
      --join-legacy allows the partner "legacy" (data made before partners existed).
  list
      List every key, with its partner, expiry and when it was last used.
  rotate --key=<id> [--overlap-hours=<n>]
      Make a new key (new id and secret) in place of this one, for the same partner;
      the old key keeps working for the overlap (default 24 hours), then expires.
  revoke --key=<id>
      Stop a key working.
  move-legacy --partner=<partner id>
      Give everything made before partners existed (partner "legacy") to the named
      partner. Stop every API server first.
  grant-customer --partner=<partner id> --customer=<customer id>
  grant-customer --partner=<partner id> --from-conversations
      Allow a partner to act for one customer, or for every customer it already
      has a conversation with.
  revoke-customer --partner=<partner id> --customer=<customer id>
      Take that permission back from the next request on.
  list-customers --partner=<partner id>
      List the customers a partner may act for.

Every command needs EUNOMIA_DATABASE_URL (the PostgreSQL address): keys live in the
database only. --help and -h need nothing. Details: docs/public-api.md.`;

const [command] = process.argv.slice(2);
// Before the database check, so the usage can be read without a database.
if (process.argv.slice(2).some((a) => a === "--help" || a === "-h")) {
  console.log(PLATFORM_KEY_USAGE);
  process.exit(0);
}
const arg = (name: string) => {
  const joined = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (joined) return joined.slice(name.length + 3);
  // `--name value` as well as `--name=value`.
  const at = process.argv.indexOf(`--${name}`);
  const next = at >= 0 ? process.argv[at + 1] : undefined;
  return next !== undefined && !next.startsWith("--") ? next : undefined;
};
const partnerArg = (allowLegacy: boolean) => {
  const raw =
    arg("partner") ?? fail("Name the partner: --partner=<the organisation this key acts for>");
  const parsed = parsePartnerId(raw as string, { allowLegacy });
  return parsed.ok ? parsed.partnerId : fail(parsed.reason);
};
const customerArg = () => {
  const raw =
    arg("customer") ??
    fail("Name the customer: --customer=<the platform's own customer id, as sent in customer_id>");
  const parsed = parseCustomerId(raw as string);
  return parsed.ok ? parsed.customerId : fail(parsed.reason);
};
const url = process.env.EUNOMIA_DATABASE_URL;
const fail = (message: string): never => {
  console.error(message);
  process.exit(2);
};
if (!url) fail("EUNOMIA_DATABASE_URL is not set: keys live in the database only.");

const pool = new pg.Pool({ connectionString: url, max: 1 });
const store = new PostgresPlatformKeyStore(pool);
const printSecret = (secret: string, keyId: string) => {
  console.log(`Key id: ${keyId}`);
  console.log(`Secret (shown once, store it now): ${secret}`);
};
try {
  const now = new Date();
  if (command === "create") {
    const name = arg("name") ?? fail("Name the key: --name=<who it is for>");
    const partnerId = partnerArg(process.argv.includes("--join-legacy"));
    const scope = (arg("scope") ?? "runtime") as KeyScope;
    if (scope !== "runtime" && scope !== "config") fail("--scope is runtime or config");
    const days = arg("days");
    const { key, secret } = newPlatformKey({
      name: name as string,
      scope,
      partnerId,
      now: now.toISOString(),
      expiresAt: days ? new Date(now.getTime() + Number(days) * 86_400_000).toISOString() : null,
    });
    await store.insert(key);
    printSecret(secret, key.keyId);
  } else if (command === "list") {
    for (const key of await store.list()) {
      console.log(
        [
          key.keyId,
          key.name,
          key.scope,
          `partner ${key.partnerId}`,
          `expires ${key.expiresAt ?? "never"}`,
          key.revokedAt ? `revoked ${key.revokedAt}` : "live",
          `last used ${key.lastUsedAt ?? "never"}`,
        ].join("  "),
      );
    }
  } else if (command === "rotate") {
    const keyId = arg("key") ?? fail("Name the key: --key=<id>");
    const rotated = await rotateKey(store, keyId as string, {
      now,
      overlapHours: Number(arg("overlap-hours") ?? 24),
    });
    if (!rotated) fail("No live key with that id.");
    else printSecret(rotated.secret, rotated.key.keyId);
  } else if (command === "move-legacy") {
    const partnerId = partnerArg(false);
    const waitSetting = process.env.EUNOMIA_MOVE_LEGACY_LOCK_TIMEOUT_MS;
    const waitMs = waitSetting === undefined || waitSetting === "" ? 15_000 : Number(waitSetting);
    // A whole number of milliseconds, 1 or more: PostgreSQL reads 0 as "wait for ever".
    if (!Number.isInteger(waitMs) || waitMs < 1) {
      fail(
        "EUNOMIA_MOVE_LEGACY_LOCK_TIMEOUT_MS must be a whole number of milliseconds, 1 or more.",
      );
    }
    // Two connections of its own: one only holds the "no API server" lock; the other does the work.
    const guard = new pg.Client({ connectionString: url });
    const work = new pg.Client({ connectionString: url });
    await guard.connect();
    await work.connect();
    try {
      // Before anything else: refuse while any API server holds its shared lock.
      const got = await guard.query<{ ok: boolean }>("select pg_try_advisory_lock($1) as ok", [
        API_PRESENCE_LOCK,
      ]);
      if (got.rows[0]?.ok !== true) {
        fail(
          "Stop every Eunomia API server first: at least one is still running. Nothing was changed.",
        );
      }
      // Bounds every wait for a table lock below, including the start-up table checks.
      await work.query(`set lock_timeout = ${waitMs}`);
      // The stores only send queries, so one connection serves them (the type wants a pool).
      const asPool = work as unknown as pg.Pool;
      await new PostgresPublicConversationStore(asPool).ready();
      await new PostgresPlatformKeyStore(asPool).ready();
      // Made now if it is not there yet, with the legacy partner's customers in it.
      await new PostgresCustomerGrantStore(asPool).ready();
      // Made or upgraded now if needed: writes of legacy conversations are the legacy partner's (#47).
      await new PostgresWriteRepository(asPool).ready();
      await work.query("begin");
      // Nothing else may read or write either table from here to the commit; it also
      // waits for transactions already using them. (Not separately testable: the start-up
      // table checks above already need the same lock, so a test cannot hold a reader
      // between them and this line. The server lock above is what keeps writers away.)
      await work.query(
        "lock table platform_keys, public_conversations, partner_customers, platform_writes in access exclusive mode",
      );
      // The partner keeps the customers the legacy partner is granted (issue #49). Only
      // those: the grants table started with every customer of the legacy conversations,
      // so granting from the conversations again would bring back one revoked since.
      const fromGrants = await work.query(
        `insert into partner_customers (partner_id, customer_id, granted_at)
         select $1, customer_id, granted_at from partner_customers where partner_id = 'legacy'
         on conflict (partner_id, customer_id) do nothing`,
        [partnerId],
      );
      await work.query("delete from partner_customers where partner_id = 'legacy'");
      const keys = await work.query(
        "update platform_keys set partner_id = $1 where partner_id = 'legacy'",
        [partnerId],
      );
      const rows = await work.query(
        "update public_conversations set partner_id = $1 where partner_id = 'legacy'",
        [partnerId],
      );
      // The write cards shown in those conversations go with them (issue #47).
      const writes = await work.query(
        "update platform_writes set partner_id = $1 where partner_id = 'legacy'",
        [partnerId],
      );
      const left = await work.query<{ n: number }>(
        `select (select count(*) from platform_keys where partner_id = 'legacy')
              + (select count(*) from public_conversations where partner_id = 'legacy')
              + (select count(*) from platform_writes where partner_id = 'legacy')
              + (select count(*) from partner_customers where partner_id = 'legacy') as n`,
      );
      if (Number(left.rows[0]?.n) !== 0) throw new Error("legacy rows are left after the move");
      await work.query("commit");
      console.log(
        `Moved ${keys.rowCount} key(s) and ${rows.rowCount} conversation(s) (with ${writes.rowCount ?? 0} write(s)) to partner ${partnerId}, and granted it ${fromGrants.rowCount ?? 0} customer(s); 0 legacy rows left.`,
      );
    } catch (error) {
      await work.query("rollback").catch(() => undefined);
      // 55P03: a table lock was not given in time (another program is using the tables).
      if ((error as { code?: string }).code === "55P03") {
        fail(
          `Could not get the tables within ${waitMs / 1000} seconds: another program is using them. Nothing was changed. Try again.`,
        );
      }
      throw error;
    } finally {
      await work.end().catch(() => undefined);
      await guard.end().catch(() => undefined);
    }
  } else if (command === "revoke") {
    const keyId = arg("key") ?? fail("Name the key: --key=<id>");
    if (!(await store.revoke(keyId as string, now.toISOString()))) fail("No key with that id.");
    console.log("Revoked.");
  } else if (command === "grant-customer" && process.argv.includes("--from-conversations")) {
    const partnerId = partnerArg(true);
    if (arg("customer") !== undefined) fail("Give --customer or --from-conversations, not both.");
    const grants = new PostgresCustomerGrantStore(pool);
    await grants.ready();
    const added = await pool.query(
      `insert into partner_customers (partner_id, customer_id, granted_at)
       select distinct $1, customer_id, $2::timestamptz from public_conversations where partner_id = $1
       on conflict (partner_id, customer_id) do nothing`,
      [partnerId, now.toISOString()],
    );
    console.log(
      `Partner ${partnerId} may now act for ${added.rowCount} more customer(s) of its own conversations.`,
    );
  } else if (command === "grant-customer" || command === "revoke-customer") {
    const partnerId = partnerArg(true);
    const customerId = customerArg();
    const quoted = quoteCustomerId(customerId);
    const grants = new PostgresCustomerGrantStore(pool);
    if (command === "grant-customer") {
      const added = await grants.grant(partnerId, customerId, now.toISOString());
      console.log(
        added
          ? `Partner ${partnerId} may now act for customer ${quoted}.`
          : `Partner ${partnerId} could already act for customer ${quoted}; nothing changed.`,
      );
    } else {
      if (!(await grants.revoke(partnerId, customerId))) {
        fail(`Partner ${partnerId} had no grant for customer ${quoted}; nothing changed.`);
      }
      console.log(
        `Revoked. From the next request, partner ${partnerId}'s keys can no longer name customer ${quoted}, and that customer's conversations read as missing to them.`,
      );
    }
  } else if (command === "list-customers") {
    const partnerId = partnerArg(true);
    const grants = new PostgresCustomerGrantStore(pool);
    for (const line of await customerListLines(grants, partnerId)) console.log(line);
  } else {
    fail(
      "Use: create, list, rotate, revoke, move-legacy, grant-customer, revoke-customer or list-customers (--help for the details)",
    );
  }
} finally {
  await pool.end();
}
