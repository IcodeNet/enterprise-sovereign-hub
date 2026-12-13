/**
 * pnpm --filter @eunomia/api platform-key create --name=<who> --partner=<partner id> [--join-legacy] [--scope=runtime|config] [--days=<n>]
 * pnpm --filter @eunomia/api platform-key list
 * pnpm --filter @eunomia/api platform-key rotate --key=<id> [--overlap-hours=<n>]
 * pnpm --filter @eunomia/api platform-key revoke --key=<id>
 * pnpm --filter @eunomia/api platform-key move-legacy --partner=<partner id>
 *
 * --partner names the organisation the key acts for. Keys with different
 * partners cannot see each other's conversations; keys with the same partner
 * share them. Use a short stable id (for example "brookfield-council").
 *
 * --partner also works as `--partner name`. "legacy" is refused unless
 * --join-legacy is given. move-legacy gives every key and conversation made
 * before partners existed (partner "legacy") to the named partner, in one
 * transaction; run it once when the first real partner is named. It refuses
 * unless every API server is stopped: it locks both tables, then looks in the
 * database for any session named "eunomia-api" (an API server's connections)
 * and stops with "Stop every Eunomia API server first: N still connected."
 *
 * The secret is printed once, by create and rotate, and cannot be read again.
 * Needs the database (EUNOMIA_DATABASE_URL): a key must survive a restart.
 */
import pg from "pg";
import {
  API_APPLICATION_NAME,
  KEY_TOOL_APPLICATION_NAME,
  nameConnections,
} from "../shared/postgres-application-name.js";
import { newPlatformKey, parsePartnerId, rotateKey, type KeyScope } from "../platform/keys.js";
import { PostgresPlatformKeyStore } from "../platform/postgres-keys.js";
import { PostgresPublicConversationStore } from "../platform/postgres-conversations.js";

const [command] = process.argv.slice(2);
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
const url = process.env.EUNOMIA_DATABASE_URL;
const fail = (message: string): never => {
  console.error(message);
  process.exit(2);
};
if (!url) fail("EUNOMIA_DATABASE_URL is not set: keys live in the database only.");

const pool = nameConnections(
  new pg.Pool({ connectionString: url, max: 1 }),
  KEY_TOOL_APPLICATION_NAME,
);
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
    await store.ready();
    // Initialise both stores before holding the only pool connection.
    await new PostgresPublicConversationStore(pool).ready();
    const client = await pool.connect();
    try {
      await client.query("begin");
      // Nothing else may read or write either table from here to the commit. This
      // waits for requests already in a transaction on them and holds back new
      // ones, so no request can create or touch a "legacy" row mid-move. The wait
      // is bounded: a stuck transaction fails the move instead of hanging it.
      await client.query("set local lock_timeout = '15s'");
      await client.query("lock table platform_keys, public_conversations in access exclusive mode");
      // The lock alone is not enough: a server that connects after the commit would
      // still serve old keys under "legacy" if it was running the old code, and a
      // server idle between requests holds no lock. So no API server may be connected.
      const others = await client.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity
         where application_name = $1 and datname = current_database() and pid <> pg_backend_pid()`,
        [API_APPLICATION_NAME],
      );
      const connected = others.rows[0]?.n ?? 0;
      if (connected > 0) {
        await client.query("rollback");
        client.release();
        await pool.end();
        fail(
          `Stop every Eunomia API server first: ${connected} still connected. Nothing was changed.`,
        );
      }
      const keys = await client.query(
        "update platform_keys set partner_id = $1 where partner_id = 'legacy'",
        [partnerId],
      );
      const rows = await client.query(
        "update public_conversations set partner_id = $1 where partner_id = 'legacy'",
        [partnerId],
      );
      const left = await client.query<{ n: number }>(
        `select (select count(*) from platform_keys where partner_id = 'legacy')
              + (select count(*) from public_conversations where partner_id = 'legacy') as n`,
      );
      if (Number(left.rows[0]?.n) !== 0) throw new Error("legacy rows are left after the move");
      await client.query("commit");
      console.log(
        `Moved ${keys.rowCount} key(s) and ${rows.rowCount} conversation(s) to partner ${partnerId}; 0 legacy rows left.`,
      );
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  } else if (command === "revoke") {
    const keyId = arg("key") ?? fail("Name the key: --key=<id>");
    if (!(await store.revoke(keyId as string, now.toISOString()))) fail("No key with that id.");
    console.log("Revoked.");
  } else {
    fail("Use: create, list, rotate, revoke or move-legacy");
  }
} finally {
  await pool.end();
}
