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
 * Upgrades: the "legacy" partner (everything made before partners existed)
 * starts allowed every customer it already has a conversation with
 * (postgres-customer-grants.ts), and `platform-key move-legacy` hands those
 * customers to the partner it names, so no working partner is locked out.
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
  /** The partner's grants, by customer id. */
  list(partnerId: string): Promise<CustomerGrant[]>;
}

/**
 * A customer id as typed on the command line: trimmed, 1 to 128 characters
 * (the public API's own limit for `customer_id`). Case is kept: it is the
 * platform's id, compared exactly as the API receives it.
 */
export function parseCustomerId(
  raw: string,
): { ok: true; customerId: string } | { ok: false; reason: string } {
  const customerId = raw.trim();
  if (customerId.length < 1 || customerId.length > 128) {
    return { ok: false, reason: "The customer id must be 1 to 128 characters." };
  }
  return { ok: true, customerId };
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
      .sort((a, b) => (a.customerId < b.customerId ? -1 : a.customerId > b.customerId ? 1 : 0))
      .map((grant) => ({ ...grant }));
  }
}
