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
 * transaction; run it once when the first real partner is named.
 *
 * The secret is printed once, by create and rotate, and cannot be read again.
 * Needs the database (EUNOMIA_DATABASE_URL): a key must survive a restart.
 */
import pg from "pg";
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
    await store.ready();
    // Initialise both stores before holding the only pool connection.
    await new PostgresPublicConversationStore(pool).ready();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const keys = await client.query(
        "update platform_keys set partner_id = $1 where partner_id = 'legacy'",
        [partnerId],
      );
      const rows = await client.query(
        "update public_conversations set partner_id = $1 where partner_id = 'legacy'",
        [partnerId],
      );
      await client.query("commit");
      console.log(
        `Moved ${keys.rowCount} key(s) and ${rows.rowCount} conversation(s) to partner ${partnerId}.`,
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
