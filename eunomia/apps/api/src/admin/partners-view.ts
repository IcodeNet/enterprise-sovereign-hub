/**
 * The read-only partner and key list's answer (E09, issue #10; doc 23,
 * section 3, item 4, docs/industrialisation/23-e09-admin-portal-inventory.md):
 * every partner of the public API, with its platform keys and the customers
 * it may act for.
 *
 * A partner is not a record of its own (doc 23, section 1.3): it exists
 * because a platform key or a customer grant names its id. So the list is
 * every partner id found in either table, by id.
 *
 * **Never the secret or its hash.** A key's secret is shown once, when it is
 * made, and only its SHA-256 hash is stored (platform/keys.ts). This answer
 * is built field by field from KEY_FIELDS below, an explicit allowlist, so
 * `secretHash` never travels with a key; a test pins every key to exactly
 * these fields and checks the hash and the secret are nowhere in the answer.
 *
 * It only reads: the key store's `list` and the grant store's `partners` and
 * `list`. Nothing here can make, rotate or revoke a key or change a grant;
 * that is still the `platform-key` command (apps/api/src/scripts/platform-key.ts).
 *
 * Reviewers only (the Policy Studio's `policy.view` in auth/permissions.ts,
 * reused: a permission of its own would be an owner decision), with developer
 * tools on or off, for the staff page at /admin (routes/dev-partners.ts).
 */
import type { CustomerGrantStore } from "../platform/customer-grants.js";
import { byIdBytes } from "../platform/customer-grants.js";
import {
  keyIsLive,
  LEGACY_PARTNER_ID,
  type KeyScope,
  type PlatformKey,
  type PlatformKeyStore,
} from "../platform/keys.js";

/** The route that serves this answer; reviewers only, served with developer tools on or off (the staff page). */
export const PARTNERS_PANEL_ROUTE = "GET /v1/dev/partners";

/**
 * How many granted customers are listed for one partner; the rest are only
 * counted, so one partner with many customers cannot make the answer huge.
 */
export const CUSTOMERS_SHOWN_PER_PARTNER = 100;

/** Live: it works now. Expired: past its expiry time. Revoked: switched off by an operator. */
export type KeyStatus = "live" | "expired" | "revoked";

/** One platform key, without its secret or hash. */
export interface PartnerKeyEntry {
  /** The key's id, which `platform-key rotate --key=<id>` and `revoke --key=<id>` take. Not a secret. */
  keyId: string;
  name: string;
  scope: KeyScope;
  status: KeyStatus;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

/** The fields of each key in the answer, in order: the allowlist. A test pins every key to exactly these. */
export const KEY_FIELDS = [
  "keyId",
  "name",
  "scope",
  "status",
  "createdAt",
  "expiresAt",
  "revokedAt",
  "lastUsedAt",
] as const satisfies ReadonlyArray<keyof PartnerKeyEntry>;

export interface PartnerEntry {
  partnerId: string;
  /** True for "legacy", the partner of every key and conversation made before partners existed. */
  legacy: boolean;
  /** Its keys, oldest first. */
  keys: PartnerKeyEntry[];
  /** The customers it may act for, by id (byte order), at most CUSTOMERS_SHOWN_PER_PARTNER. */
  customers: Array<{ customerId: string; grantedAt: string }>;
  /** How many customers it may act for in all, listed or not. */
  customerCount: number;
}

export interface PartnersView {
  /** The public API is served only with a database: without one there are no keys or grants. */
  publicApi: { on: true } | { on: false; reason: "no database" };
  /** Every partner named by a key or a grant, by id (byte order). Empty: none yet. */
  partners: PartnerEntry[];
}

/** What the route reads: the public API's own stores, or null when it has none (no database). */
export interface PartnersSources {
  keys: PlatformKeyStore;
  customerGrants: CustomerGrantStore;
}

/**
 * Builds the answer from the two stores. Each value is copied into a new plain
 * value, one field at a time, so nothing else on a stored key goes with it.
 */
export async function partnersView(
  sources: PartnersSources | null,
  now: Date = new Date(),
): Promise<PartnersView> {
  if (sources === null) return { publicApi: { on: false, reason: "no database" }, partners: [] };
  const keys = await sources.keys.list();
  const grantPartners = await sources.customerGrants.partners();
  const ids = [...new Set([...keys.map((key) => key.partnerId), ...grantPartners])].sort(byIdBytes);
  const partners: PartnerEntry[] = [];
  for (const partnerId of ids) {
    const grants = grantPartners.includes(partnerId)
      ? await sources.customerGrants.list(partnerId)
      : [];
    partners.push({
      partnerId: String(partnerId),
      legacy: partnerId === LEGACY_PARTNER_ID,
      keys: keys
        .filter((key) => key.partnerId === partnerId)
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
        .map((key) => ({
          keyId: String(key.keyId),
          name: String(key.name),
          scope: key.scope,
          status: statusOf(key, now),
          createdAt: String(key.createdAt),
          expiresAt: key.expiresAt === null ? null : String(key.expiresAt),
          revokedAt: key.revokedAt === null ? null : String(key.revokedAt),
          lastUsedAt: key.lastUsedAt === null ? null : String(key.lastUsedAt),
        })),
      customers: grants.slice(0, CUSTOMERS_SHOWN_PER_PARTNER).map((grant) => ({
        customerId: String(grant.customerId),
        grantedAt: String(grant.grantedAt),
      })),
      customerCount: grants.length,
    });
  }
  return { publicApi: { on: true }, partners };
}

/**
 * Revoked wins over expired: an operator switched it off, whatever its expiry
 * said. Otherwise it is live by the same rule the public API's key check uses
 * (keyIsLive), so the list never says "live" for a key the API would refuse.
 */
function statusOf(key: PlatformKey, now: Date): KeyStatus {
  if (key.revokedAt !== null) return "revoked";
  return keyIsLive(key, now.getTime()) ? "live" : "expired";
}
