/**
 * Which customers each partner may act for on the public API (issue #49,
 * docs/public-api.md, "Customers a partner may act for").
 *
 * Customer ids are the platform's own names for its customers, and two
 * partners on one installation could use the same ones. Without this list any
 * partner's key could start a conversation naming another partner's customer,
 * and every turn would then run as that customer (their goal, records, rate
 * limit and write cards). So a partner may only name a customer it has been
 * explicitly allowed to act for: deny by default. The operator grants and
 * revokes with `platform-key grant-customer` / `revoke-customer`.
 *
 * Revoking takes effect at once, also for that customer's conversations
 * already started: they then read as missing to the partner.
 *
 * Upgrades: every partner, "legacy" included, starts allowed every customer it
 * already has a conversation with (postgres-customer-grants.ts), and
 * `platform-key move-legacy` hands the legacy partner's grants to the partner
 * it names, so no working partner is locked out.
 *
 * Revoking takes effect from the next request: one already past the check
 * finishes.
 */
export interface CustomerGrant {
  partnerId: string;
  customerId: string;
  grantedAt: string;
}

export interface CustomerGrantStore {
  /** True only when this partner has been allowed to act for this customer. */
  allows(partnerId: string, customerId: string): Promise<boolean>;
  /** Allows it; true when it is new, false when it was already allowed. */
  grant(partnerId: string, customerId: string, at: string): Promise<boolean>;
  /** False when there was no such grant. */
  revoke(partnerId: string, customerId: string): Promise<boolean>;
  /** The partner's grants, by customer id (byte order, the same in every store). */
  list(partnerId: string): Promise<CustomerGrant[]>;
  /** Every partner allowed this customer, in the same order. */
  partnersOf(customerId: string): Promise<string[]>;
  /**
   * Every partner with at least one grant, by id (byte order). Read only; the
   * reviewers' partner list uses it (admin/partners-view.ts).
   */
  partners(): Promise<string[]>;
}

/**
 * A customer id as typed on the command line, under the public API's own rule
 * for `customer_id` (CUSTOMER_ID_RULE): 1 to 128 characters, no NUL character.
 * Used exactly as given, never trimmed or lower-cased: the API compares the
 * id exactly as the partner's server sends it, so a grant for a tidied id
 * would not match. Quote an id with spaces in the shell.
 */
export function parseCustomerId(
  raw: string,
): { ok: true; customerId: string } | { ok: false; reason: string } {
  if (raw.length < 1 || raw.length > 128 || raw.includes("\u0000")) {
    return {
      ok: false,
      reason:
        "The customer id must be 1 to 128 characters with no NUL character, exactly as your server sends it in customer_id.",
    };
  }
  return { ok: true, customerId: raw };
}

/** Byte order of the UTF-8 id: what PostgreSQL's `collate "C"` gives, so both stores agree. */
export const byIdBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/**
 * A customer id as the key tool prints it: in double quotes, JSON-style, so
 * spaces at its ends show (`" x "` is not `"x"`) and nothing in it can pass
 * for the rest of the line (issue #61). Every character outside printable
 * ASCII (space to `~`) is written as a `\uXXXX` escape (issue #67), so two
 * ids that look the same on screen print differently: a non-breaking space
 * (U+00A0) prints as `\u00a0`, a zero-width space (U+200B) as `\u200b`, a
 * right-to-left override (U+202E, which would reverse the text after it) as
 * `\u202e`. Accented letters are escaped too (U+00E9, e with an acute
 * accent, prints as `\u00e9`): the same letter can also be written as `e`
 * plus a combining accent (`e\u0301`), which looks identical but is a
 * different id. A character beyond U+FFFF (an emoji, say) is written as its
 * two UTF-16 halves (`\ud83d\ude00`), as JSON does, so the printed id is
 * still valid JSON and `JSON.parse` gives back the id.
 */
export const quoteCustomerId = (customerId: string) =>
  JSON.stringify(customerId).replace(
    /[^\x20-\x7e]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

/**
 * What `platform-key list-customers --partner=<id>` prints (issue #61): one
 * line per customer, its id quoted, when it was granted and, for a customer
 * granted to other partners too, which ones (allowed since issue #47: each
 * partner reaches only its own conversations and writes, but an operator
 * reviewing a partner's list should see it); then a count. Plain text, for a
 * person to read.
 */
export async function customerListLines(
  grants: CustomerGrantStore,
  partnerId: string,
): Promise<string[]> {
  const lines: string[] = [];
  let shared = 0;
  for (const grant of await grants.list(partnerId)) {
    const others = (await grants.partnersOf(grant.customerId)).filter((p) => p !== partnerId);
    if (others.length > 0) shared += 1;
    lines.push(
      `${quoteCustomerId(grant.customerId)}  granted ${grant.grantedAt}` +
        (others.length > 0 ? `  also granted to: ${others.join(", ")}` : ""),
    );
  }
  lines.push(
    `${lines.length} customer(s) for partner ${partnerId}` +
      (shared > 0 ? `; ${shared} also granted to other partners.` : "."),
  );
  return lines;
}

/** Tests, and nowhere else: a grant must survive a restart. */
export class MemoryCustomerGrantStore implements CustomerGrantStore {
  private readonly grants = new Map<string, CustomerGrant>();

  /** Optionally starts with these grants: `{ partnerId: [customer ids] }`. */
  public constructor(initial: Record<string, string[]> = {}) {
    const at = new Date().toISOString();
    for (const [partnerId, customerIds] of Object.entries(initial)) {
      for (const customerId of customerIds) {
        this.grants.set(MemoryCustomerGrantStore.key(partnerId, customerId), {
          partnerId,
          customerId,
          grantedAt: at,
        });
      }
    }
  }

  private static key(partnerId: string, customerId: string) {
    return `${partnerId}\u0000${customerId}`;
  }

  public async allows(partnerId: string, customerId: string): Promise<boolean> {
    return this.grants.has(MemoryCustomerGrantStore.key(partnerId, customerId));
  }

  public async grant(partnerId: string, customerId: string, at: string): Promise<boolean> {
    const key = MemoryCustomerGrantStore.key(partnerId, customerId);
    if (this.grants.has(key)) return false;
    this.grants.set(key, { partnerId, customerId, grantedAt: at });
    return true;
  }

  public async revoke(partnerId: string, customerId: string): Promise<boolean> {
    return this.grants.delete(MemoryCustomerGrantStore.key(partnerId, customerId));
  }

  public async list(partnerId: string): Promise<CustomerGrant[]> {
    return [...this.grants.values()]
      .filter((grant) => grant.partnerId === partnerId)
      .sort((a, b) => byIdBytes(a.customerId, b.customerId))
      .map((grant) => ({ ...grant }));
  }

  public async partnersOf(customerId: string): Promise<string[]> {
    return [...this.grants.values()]
      .filter((grant) => grant.customerId === customerId)
      .map((grant) => grant.partnerId)
      .sort(byIdBytes);
  }

  public async partners(): Promise<string[]> {
    return [...new Set([...this.grants.values()].map((grant) => grant.partnerId))].sort(byIdBytes);
  }
}
