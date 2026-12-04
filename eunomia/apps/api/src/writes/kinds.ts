/**
 * The core's code for each write a pack may offer (domain/writes.ts,
 * WRITE_KINDS): what the card offers (the customer's accounts, or the
 * resident's collections), and the facts each line is filled from. Read
 * from the platform's own data (savings: the same data the customer's turns
 * read), never from the message or a model.
 */
import { z } from "zod";
import { getAccessTimeline, mockStore, type SavingsStore } from "@eunomia/tools";
import { bankName, formatGbp, formatIsoDate } from "../agent/eunomia-agent.js";
import type { WriteOption } from "./store.js";

export interface WriteKind {
  /** The request's field for the choice the customer made ("account_id"). */
  optionField: string;
  options(input: {
    customerId: string;
    savings?: () => Promise<SavingsStore>;
    /** The platform's data reads for this customer (councils: their collections). */
    read?: (tool: string) => Promise<unknown>;
    /** Today, YYYY-MM-DD: notice counts from the day it is given. */
    asOf: string;
  }): Promise<WriteOption[]>;
  /** How a date the platform sends back is written ("23 February 2027"). */
  formatDate(isoDate: string): string;
  /** How an amount in pence is written ("£1,500.00"); absent: the write has no amount. */
  formatAmount?(minorUnits: number): string;
}

/**
 * The part of a balance notice may be given on, by the bank's own terms
 * (the product's partialNotice); null: the whole balance only. A balance too
 * small for any part (less than the smallest part plus what must stay) has
 * none.
 */
export function noticePart(
  balanceMinorUnits: number,
  terms: { minWithdrawalMinorUnits: number; minRemainingMinorUnits: number } | undefined,
): { minMinorUnits: number; maxMinorUnits: number } | null {
  if (!terms) return null;
  const max = balanceMinorUnits - terms.minRemainingMinorUnits;
  if (max < terms.minWithdrawalMinorUnits) return null;
  return { minMinorUnits: terms.minWithdrawalMinorUnits, maxMinorUnits: max };
}

/**
 * Giving notice: every notice account the customer holds, with its balance
 * and the day the money would be available if notice were given today
 * (getAccessTimeline's own rule), and the part of it notice may be given
 * on when the bank allows one. The platform's answer may name another day;
 * the reply then uses the platform's.
 */
const giveNotice: WriteKind = {
  optionField: "account_id",
  async options({ customerId, savings, asOf }) {
    // One read of the platform's data for both: the timeline and each product's terms.
    const store = savings ? await savings() : mockStore;
    const timeline = await getAccessTimeline.execute(
      { asOf },
      { customerId, savings: async () => store },
    );
    const productOf = new Map(
      store.getAccountsForCustomer(customerId).map((a) => [a.accountId, a.productId]),
    );
    return timeline
      .filter((account) => account.access === "notice")
      .map((account) => {
        const productId = productOf.get(account.accountId);
        const terms = productId ? store.getProduct(productId)?.partialNotice : undefined;
        const part = noticePart(account.balance.minorUnits, terms);
        return {
          accountId: account.accountId,
          account: `${bankName(account.bankGroup)} · ${account.productName}${account.ownership === "joint" ? " (joint)" : ""}`,
          facts: {
            balance: formatGbp(account.balance.minorUnits),
            availableOn: formatIsoDate(account.availableOn),
            ...(part
              ? {
                  minAmount: formatGbp(part.minMinorUnits),
                  maxAmount: formatGbp(part.maxMinorUnits),
                }
              : {}),
          },
          wholeMinorUnits: account.balance.minorUnits,
          ...(part ? { part } : {}),
        };
      });
  },
  formatDate: formatIsoDate,
  formatAmount: formatGbp,
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** One plain line from the council's system: shown to the resident as it was sent. */
const PLAIN_LINE = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^\p{Cc}]+$/u);

/**
 * The council's `listRecentCollections` answer: the resident's recent
 * collections, each with the last day the council takes a report of it as
 * missed. The council decides that day (owner, 2026-11-28), by its own
 * rules for each bin and each week; we never work it out.
 */
export const RecentCollections = z.object({
  collections: z
    .array(
      z.object({
        collectionId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
        bins: PLAIN_LINE,
        collectionDate: z.string().regex(ISO_DATE),
        reportableUntil: z.string().regex(ISO_DATE),
      }),
    )
    .max(20),
});

/**
 * Reporting a missed bin: each collection the council still takes a report
 * of, from collection day to the council's last day for it. One the council
 * sends outside that (a day still to come, or past its last day) is not
 * offered; the council checks again when the report arrives.
 */
const reportMissedBin: WriteKind = {
  optionField: "collection_id",
  async options({ read, asOf }) {
    if (!read) throw new Error("listRecentCollections is not bound");
    const { collections } = RecentCollections.parse(await read("listRecentCollections"));
    return collections
      .filter((c) => c.collectionDate <= asOf && asOf <= c.reportableUntil)
      .map((c) => ({
        accountId: c.collectionId,
        account: c.bins.charAt(0).toUpperCase() + c.bins.slice(1),
        facts: {
          bins: c.bins,
          date: formatIsoDate(c.collectionDate),
          reportableUntil: formatIsoDate(c.reportableUntil),
        },
      }));
  },
  formatDate: formatIsoDate,
};

export const WRITE_KIND_CODE: Record<string, WriteKind> = { giveNotice, reportMissedBin };
