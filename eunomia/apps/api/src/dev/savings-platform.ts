/**
 * A fictional savings platform's system, for local development and tests
 * only (docs/platform-tools.md, Writes): it sends the sample customers'
 * accounts and the listed products as the platform's own data reads, and
 * gives notice on a notice account, on the whole balance or, where the
 * bank allows, on part of it. It keeps what it did, as a platform
 * must: the same idempotency key always gets the same answer, and notice
 * already given on an account is refused. All fictional.
 */
import { loadSampleData, mockStore } from "@eunomia/tools";
import type { RecordsFile, WriteHandler } from "./records-server.js";

/** One customer's `listAccounts` answer: their accounts, and each co-holder's total at that bank. */
function accountsFor(customerId: string) {
  const accounts = mockStore.getAccountsForCustomer(customerId);
  const coHolderTotals = accounts.flatMap((account) =>
    account.holderIds
      .filter((holderId) => holderId !== customerId)
      .map((holderId) => ({
        holderId,
        bankGroup: account.bankGroup,
        minorUnits: mockStore.holderShareAtBank(holderId, account.bankGroup),
      })),
  );
  const unique = [
    ...new Map(coHolderTotals.map((t) => [`${t.holderId}:${t.bankGroup}`, t])).values(),
  ];
  return { accounts, coHolderTotals: unique };
}

/** The sample customers, as `listAccounts` and `listProducts` answer for each. */
export function savingsPlatformFiles(paths: { accounts: string; products: string }): RecordsFile[] {
  const customers = [
    ...new Set(loadSampleData().accounts.flatMap((account) => account.holderIds)),
  ].sort();
  return [
    {
      tool: "listAccounts",
      path: paths.accounts,
      customers: Object.fromEntries(customers.map((c) => [c, accountsFor(c)])),
    },
    {
      tool: "listProducts",
      path: paths.products,
      customers: Object.fromEntries(
        customers.map((c) => [c, { products: mockStore.listProducts() }]),
      ),
    },
  ];
}

const addDays = (isoDate: string, days: number) => {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/** Whether the bank's own terms allow notice on this part of the balance. */
function partAllowed(
  account: { balanceMinorUnits: number },
  product: { partialNotice?: { minWithdrawalMinorUnits: number; minRemainingMinorUnits: number } },
  body: Record<string, unknown>,
): boolean {
  const amount = body.amount_minor_units;
  const terms = product.partialNotice;
  return (
    terms !== undefined &&
    typeof amount === "number" &&
    Number.isInteger(amount) &&
    amount >= terms.minWithdrawalMinorUnits &&
    amount <= account.balanceMinorUnits - terms.minRemainingMinorUnits
  );
}

/** Giving notice, with the platform's own memory of keys and of notices given. */
export function giveNoticeHandler(
  path: string,
  options: { today?: () => string } = {},
): WriteHandler & { given: Map<string, unknown>; requests: number } {
  const byKey = new Map<string, unknown>();
  const given = new Map<string, unknown>();
  const handler = {
    tool: "giveNotice",
    path,
    given,
    requests: 0,
    answer(customerId: string, body: Record<string, unknown>) {
      handler.requests += 1;
      const key = typeof body.idempotency_key === "string" ? body.idempotency_key : "";
      if (!key) return { status: "refused", reason: "The request had no idempotency key." };
      const seen = byKey.get(key);
      if (seen) return seen;
      const account = mockStore
        .getAccountsForCustomer(customerId)
        .find((a) => a.accountId === body.account_id);
      const product = account ? mockStore.getProduct(account.productId) : undefined;
      let answer: unknown;
      if (!account || product?.access !== "notice") {
        answer = { status: "refused", reason: "This isn't one of your notice accounts." };
      } else if (given.has(account.accountId)) {
        answer = { status: "refused", reason: "Notice has already been given on this account." };
      } else if (body.amount_minor_units !== undefined && !partAllowed(account, product, body)) {
        answer = {
          status: "refused",
          reason: "That amount is outside what the bank allows for this account.",
        };
      } else {
        const today = options.today?.() ?? new Date().toISOString().slice(0, 10);
        const part = body.amount_minor_units as number | undefined;
        answer = {
          status: "done",
          reference: `NTC-${key.replaceAll("-", "").slice(0, 8).toUpperCase()}`,
          availableOn: addDays(today, product.noticeDays ?? 0),
          // A part is confirmed by its amount, so the caller knows it was not the whole.
          ...(part !== undefined ? { amountMinorUnits: part } : {}),
        };
        given.set(account.accountId, answer);
      }
      byKey.set(key, answer);
      return answer;
    },
  };
  return handler;
}
