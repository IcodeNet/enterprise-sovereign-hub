/**
 * The partner and key list's data (GET /v1/dev/partners; E09, issue #10; doc
 * 23, section 3, item 4) and the plain words it is shown in. Read only: it
 * lists every partner of the public API, each platform key's name, scope,
 * status and times, and the customers each partner may act for, and changes
 * nothing. The server never sends a key's secret or its hash.
 *
 * A partner is a business whose own server calls the public API with a
 * platform key (a secret that identifies that server, not a person). A grant
 * lets a partner act for one customer id. Keys and grants are made by an
 * operator with the `platform-key` command, not here.
 */
import { closingTime } from "./settings-panel";

export type KeyStatus = "live" | "expired" | "revoked";

export type PartnerKey = {
  keyId: string;
  name: string;
  scope: string;
  status: KeyStatus;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
};

export type Partner = {
  partnerId: string;
  legacy: boolean;
  keys: PartnerKey[];
  customers: Array<{ customerId: string; grantedAt: string }>;
  customerCount: number;
};

export type PartnersView = {
  publicApi: { on: true } | { on: false; reason: string };
  partners: Partner[];
};

/** Where partners, keys and grants are described (the E09 inventory, section 1.3). */
export const PARTNERS_INVENTORY_URL =
  "https://github.com/IcodeNet/enterprise-sovereign-hub/blob/industrialisation/eunomia/eunomia/docs/industrialisation/23-e09-admin-portal-inventory.md#13-tenants-partners-customers-and-key-rotation";

/** The public API's own guide: keys, scopes and "Customers a partner may act for". */
export const PUBLIC_API_DOC_URL =
  "https://github.com/IcodeNet/enterprise-sovereign-hub/blob/industrialisation/eunomia/eunomia/docs/public-api.md";

const STATUS_WORDS: Record<KeyStatus, string> = {
  live: "Live: the public API accepts it now",
  expired: "Expired: past its expiry time, so the public API refuses it",
  revoked: "Revoked: switched off by an operator, so the public API refuses it",
};

/** A key's status in words, saying what it means for the partner's server. */
export function keyStatusWords(status: KeyStatus): string {
  return STATUS_WORDS[status] ?? `${status} (not described here yet)`;
}

/** What each platform-key scope may call (the same words as the Policy Studio's R8). */
const SCOPE_WORDS: Record<string, string> = {
  runtime: "the conversation and confirmation routes a partner's system uses while running",
  config: "setting-up routes (none exist yet)",
};

/** A scope id with its meaning, e.g. "runtime (the conversation and … routes …)". */
export function keyScopeWords(scope: string): string {
  const meaning = SCOPE_WORDS[scope];
  return meaning ? `${scope} (${meaning})` : `${scope} (not described here yet)`;
}

/** A time in words with its zone, or what its absence means for this field. */
export function timeOrWords(iso: string | null, absent: string): string {
  return iso === null ? absent : closingTime(iso);
}

/**
 * A customer id as the `platform-key list-customers` command prints it: in
 * double quotes, every character outside printable ASCII written as a \uXXXX
 * escape, so spaces at its ends and look-alike characters show (the same rule
 * as quoteCustomerId in apps/api/src/platform/customer-grants.ts).
 */
export function quoteCustomerId(customerId: string): string {
  return JSON.stringify(customerId).replace(
    /[^\x20-\x7e]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** One key's rows, each with a label and its value in words, in the order shown. */
export function keyRows(key: PartnerKey): Array<{ id: string; label: string; value: string }> {
  return [
    { id: "status", label: "Status", value: keyStatusWords(key.status) },
    { id: "scope", label: "Scope (which routes it may call)", value: keyScopeWords(key.scope) },
    { id: "created", label: "Created", value: timeOrWords(key.createdAt, "not recorded") },
    { id: "expires", label: "Expires", value: timeOrWords(key.expiresAt, "never (no expiry set)") },
    { id: "revoked", label: "Revoked", value: timeOrWords(key.revokedAt, "not revoked") },
    { id: "last-used", label: "Last used", value: timeOrWords(key.lastUsedAt, "never used") },
    {
      id: "key-id",
      label: "Key id (not a secret: what platform-key rotate and revoke take as --key)",
      value: key.keyId,
    },
  ];
}

/** The partner's heading, with "legacy" explained where it applies. */
export function partnerHeading(partner: Partner): string {
  return partner.legacy
    ? `Partner ${partner.partnerId} (keys and conversations made before partners existed)`
    : `Partner ${partner.partnerId}`;
}

/** The customers line, saying how many there are and how many are shown. */
export function customersSummary(partner: Partner): string {
  if (partner.customerCount === 0) return "No customers granted yet: it may act for no one.";
  const shown = partner.customers.length;
  const total = partner.customerCount;
  const noun = total === 1 ? "customer" : "customers";
  return shown < total
    ? `May act for ${total} ${noun}; the first ${shown} are listed, by id.`
    : `May act for ${total} ${noun}, listed by id.`;
}

/** The sentence shown when the list is empty, saying why. */
export function emptyStateMessage(view: PartnersView): string | null {
  if (!view.publicApi.on)
    return "No partners: this server has no public API, because it has no database (EUNOMIA_DATABASE_URL is not set).";
  if (view.partners.length === 0)
    return "No partners yet: no platform key has been made and no customer has been granted. An operator makes both with the platform-key command.";
  return null;
}

/** The sentence shown when the list could not be read; a 403 means the signed-in person is not a reviewer. */
export function partnersErrorMessage(status: number): string {
  if (status === 403)
    return "The partner and key list is for reviewers: sign in with a reviewer profile to read the partners and their keys.";
  if (status === 404)
    return "The partner and key list is not served by this server (its API is older than the staff page).";
  if (status === 503)
    return "The partner list could not be read just now (HTTP 503). Try again shortly.";
  return `The partner list could not be read (HTTP ${status}).`;
}
