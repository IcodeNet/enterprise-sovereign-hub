/**
 * pnpm --filter @eunomia/api platform-key create --name=<who> --partner=<partner id> [--scope=runtime|config] [--days=<n>]
 * pnpm --filter @eunomia/api platform-key list
 * pnpm --filter @eunomia/api platform-key rotate --key=<id> [--overlap-hours=<n>]
 * pnpm --filter @eunomia/api platform-key revoke --key=<id>
 *
 * --partner names the organisation the key acts for. Keys with different
 * partners cannot see each other's conversations; keys with the same partner
 * share them. Use a short stable id (for example "brookfield-council").
 *
 * The secret is printed once, by create and rotate, and cannot be read again.
 * Needs the database (EUNOMIA_DATABASE_URL): a key must survive a restart.
 */
import pg from "pg";
import { newPlatformKey, rotateKey, type KeyScope } from "../platform/keys.js";
import { PostgresPlatformKeyStore } from "../platform/postgres-keys.js";

const [command] = process.argv.slice(2);
const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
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
    const partnerId =
      arg("partner") ?? fail("Name the partner: --partner=<the organisation this key acts for>");
    const scope = (arg("scope") ?? "runtime") as KeyScope;
    if (scope !== "runtime" && scope !== "config") fail("--scope is runtime or config");
    const days = arg("days");
    const { key, secret } = newPlatformKey({
      name: name as string,
      scope,
      partnerId: partnerId as string,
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
  } else if (command === "revoke") {
    const keyId = arg("key") ?? fail("Name the key: --key=<id>");
    if (!(await store.revoke(keyId as string, now.toISOString()))) fail("No key with that id.");
    console.log("Revoked.");
  } else {
    fail("Use: create, list, rotate or revoke");
  }
} finally {
  await pool.end();
}
