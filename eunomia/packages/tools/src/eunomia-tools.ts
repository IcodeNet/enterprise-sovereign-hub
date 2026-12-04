import { z } from "zod";
import { hindsight, type AccessRule } from "@eunomia/savings-engine";
import { addMonths, mockStore, type SavingsStore } from "./mock-store.js";

/** Every tool call runs with this authenticated scope — never trusts an ID sent in a chat message. */
/** A FAQ search the turn hands in: an installation's own corpus instead of the built-in passages. */
export type FaqSearch = (
  query: string,
  limit: number,
) => Array<{ faqId: string; title: string; excerpt: string }>;

export interface ToolContext {
  customerId: string;
  /**
   * Where searchFaq looks, when the turn chooses (roadmap 9, owner ask
   * 2026-11-06); missing: the built-in passages. Its results still pass the
   * tool's output check.
   */
  faqSearch?: FaqSearch;
  /**
   * The savings data this turn reads (fix 6): what the platform's own system
   * sent, as a store the rules run over. Missing: the installation's sample
   * data. The protection rule and the built-in passages are the core's and
   * never come from here.
   */
  savings?: () => Promise<SavingsStore>;
}

/** A tool's reads go through this turn's store, the platform's or the sample data. */
function withStore<Input, Output>(
  execute: (input: Input, ctx: ToolContext, store: SavingsStore) => Output | Promise<Output>,
): (input: Input, ctx: ToolContext) => Promise<Output> {
  return async (input, ctx) => execute(input, ctx, ctx.savings ? await ctx.savings() : mockStore);
}

export interface ToolDefinition<Input, Output> {
  name: string;
  /** The data system the tool reads, as the evidence names it (roadmap item 2). */
  source: string;
  description: string;
  input: z.ZodType<Input>;
  output: z.ZodType<Output>;
  /** Checks the input against `input` and the result against `output`; throws ToolContractError on either. */
  execute: (input: Input, ctx: ToolContext) => Promise<Output>;
}

/**
 * A tool's input or output broke its declared schema (roadmap item 2). Not a
 * passing outage, so the caller does not retry it: the same call would break
 * the same way. Carries where it broke (paths and zod codes), never the
 * values, so a log line cannot leak a balance or a customer's details.
 */
export class ToolContractError extends Error {
  public constructor(
    public readonly tool: string,
    public readonly side: "input" | "output",
    public readonly issues: Array<{ path: string; code: string }>,
  ) {
    super(
      `${tool} ${side} broke its schema: ${issues.map((i) => `${i.path || "(root)"} ${i.code}`).join("; ")}`,
    );
    this.name = "ToolContractError";
  }
}

/**
 * Lets the API record every tool call (its input, its checked output, or the
 * error) in its traces without this package knowing about any tracing tool.
 * One process-wide observer, set once at start-up; none means no recording.
 */
export interface ToolCallObserver {
  around<T>(
    call: { tool: string; source: string; input: unknown },
    run: () => Promise<T>,
  ): Promise<T>;
}

let toolCallObserver: ToolCallObserver | null = null;

export function setToolCallObserver(observer: ToolCallObserver | null): void {
  toolCallObserver = observer;
}

/**
 * Records a call made outside this package (a platform's own tool, read by
 * the API) the same way as the tools here: one span with its input and its
 * checked output, so every tool answer is traced alike.
 */
export function aroundToolCall<T>(
  call: { tool: string; source: string; input: unknown },
  run: () => Promise<T>,
): Promise<T> {
  return toolCallObserver ? toolCallObserver.around(call, run) : run();
}

export function issuesOf(error: z.ZodError): Array<{ path: string; code: string }> {
  return error.issues.map((issue) => ({ path: issue.path.join("."), code: issue.code }));
}

/**
 * Every tool checks what goes in and what comes out at run time, not only
 * at compile time: a data source can return a shape the types never saw
 * (a missing balance, a rate as text), and an answer must never be built
 * on it. The checked output is what the caller gets.
 */
function defineTool<Input, Output>(
  name: string,
  def: Omit<ToolDefinition<Input, Output>, "name" | "execute"> & {
    execute: (input: Input, ctx: ToolContext) => Promise<Output> | Output;
  },
): ToolDefinition<Input, Output> {
  return {
    name,
    source: def.source,
    description: def.description,
    input: def.input,
    output: def.output,
    async execute(input, ctx) {
      const run = async () => {
        const checkedInput = def.input.safeParse(input);
        if (!checkedInput.success) {
          throw new ToolContractError(name, "input", issuesOf(checkedInput.error));
        }
        const output = await def.execute(checkedInput.data, ctx);
        const checkedOutput = def.output.safeParse(output);
        if (!checkedOutput.success) {
          throw new ToolContractError(name, "output", issuesOf(checkedOutput.error));
        }
        return checkedOutput.data;
      };
      return toolCallObserver
        ? toolCallObserver.around({ tool: name, source: def.source, input }, run)
        : run();
    },
  };
}

// ---------------------------------------------------------------------------
// getAccountDetails — Lesson 2 (dependency-injected tool calling)
// ---------------------------------------------------------------------------
const AccountSummary = z.object({
  accountId: z.string(),
  bankGroup: z.string(),
  productId: z.string(),
  /** Customer-facing product name, so replies never show internal ids. */
  productName: z.string(),
  ownership: z.enum(["sole", "joint"]),
  isa: z.boolean(),
  balance: z.object({ currency: z.literal("GBP"), minorUnits: z.number().int().nonnegative() }),
  /**
   * The account's own terms, so one account's details can be told in one
   * reply ("tell me everything about my fixed term"): its own rate today
   * (it can differ from the product's), how money gets out, and for a fixed
   * term the day it matures. Before, only the balance was here and such a
   * question got the list of products banks list on the platform (routing eval, 2026-11-06).
   */
  annualRatePercent: z.number(),
  access: z.enum(["instant", "notice", "fixed"]),
  noticeDays: z.number().int().nullable(),
  maturesOn: z.string().nullable(),
});

export const getAccountDetails = defineTool("getAccountDetails", {
  source: "Account records",
  description: "List the authenticated customer's savings accounts.",
  input: z.object({}),
  output: z.array(AccountSummary),
  execute: withStore((_input, ctx, store) =>
    store.getAccountsForCustomer(ctx.customerId).map((a) => {
      const product = store.getProduct(a.productId);
      return {
        accountId: a.accountId,
        bankGroup: a.bankGroup,
        productId: a.productId,
        productName: product?.name ?? a.productId,
        ownership: a.holderIds.length > 1 ? ("joint" as const) : ("sole" as const),
        isa: product?.isa ?? false,
        balance: { currency: a.currency, minorUnits: a.balanceMinorUnits },
        annualRatePercent:
          store.rateHistoryForAccount(a.accountId).at(-1)?.ratePercent ??
          product?.annualRatePercent ??
          0,
        access: product?.access ?? ("instant" as const),
        noticeDays: product?.access === "notice" ? (product.noticeDays ?? 0) : null,
        maturesOn:
          product?.access === "fixed" && product.termMonths !== null
            ? addMonths(a.openedOn, product.termMonths)
            : null,
      };
    }),
  ),
});

// ---------------------------------------------------------------------------
// getFscsCoverage — Part X capstone: deterministic coverage, model has NO
// financial input. This mirrors the exact fix the book's proofreading pass
// required: the model cannot supply or alter balances or the scheme limit.
// ---------------------------------------------------------------------------
const CoverageOutput = z.object({
  eligible: z.object({ currency: z.literal("GBP"), minorUnits: z.number().int() }),
  covered: z.object({ currency: z.literal("GBP"), minorUnits: z.number().int() }),
  uncovered: z.object({ currency: z.literal("GBP"), minorUnits: z.number().int() }),
  schemeVersion: z.string(),
  /**
   * The per-person, per-banking-group limit the coverage was worked out with.
   * Returned so a reply can quote it from evidence: without it, a live model
   * asked "what's the limit?" fills the gap from training data (it said £85,000).
   */
  limit: z.object({ currency: z.literal("GBP"), minorUnits: z.number().int() }),
  /** ISO date the limit took effect. */
  limitEffectiveFrom: z.string(),
  /** The limit this one replaced and its last day, for questions about the past. */
  previousLimit: z.object({
    currency: z.literal("GBP"),
    minorUnits: z.number().int(),
    until: z.string(),
  }),
  /**
   * Every balance in full, as the account summary shows it. Without it a joint
   * customer saw £70,000 in their summary, then "all £40,000 is protected" (their
   * share), with nothing to say why the figures differ.
   */
  totalHeld: z.object({ currency: z.literal("GBP"), minorUnits: z.number().int() }),
  /** How the limit applies to joint accounts, so no one has to calculate a joint total. */
  jointAccounts: z.object({
    basis: z.literal("per_eligible_holder"),
    limitPerHolder: z.object({ currency: z.literal("GBP"), minorUnits: z.number().int() }),
    /**
     * Each of the customer's joint accounts with its full balance, their share
     * and the other holders' share, so a reply can explain the split from data.
     */
    accounts: z.array(
      z.object({
        accountId: z.string(),
        bankGroup: z.string(),
        productName: z.string(),
        balanceMinorUnits: z.number().int(),
        yourShareMinorUnits: z.number().int(),
        otherHoldersShareMinorUnits: z.number().int(),
        /**
         * Whether every other holder is within their own limit at this bank.
         * Only the yes/no leaves the tool: never another holder's balances.
         */
        otherHoldersWithinLimit: z.boolean(),
      }),
    ),
  }),
  /**
   * Each banking group with its own protected and above-limit amounts. Totals
   * alone cannot tell a customer where money is unprotected, and naming the
   * group from totals would mean the model doing the arithmetic.
   */
  byBankGroup: z.array(
    z.object({
      bankGroup: z.string(),
      /** The customer's share at this bank: what counts toward their limit. */
      minorUnits: z.number().int(),
      /** Every balance at this bank in full, joint ones included. */
      heldMinorUnits: z.number().int(),
      protectedMinorUnits: z.number().int(),
      aboveLimitMinorUnits: z.number().int(),
    }),
  ),
});

export const getFscsCoverage = defineTool("getFscsCoverage", {
  source: "Account records and the protection scheme rules",
  description:
    "Calculate deposit-protection coverage for the authenticated customer. Takes no financial input from the model.",
  input: z.object({}),
  output: CoverageOutput,
  execute: withStore((_input, ctx, store) => {
    const balances = store.listEligibleBalancesForCustomer(ctx.customerId);
    const rule = mockStore.currentProtectionRule();

    const byGroup = new Map<string, { share: number; held: number }>();
    for (const b of balances) {
      const group = byGroup.get(b.bankGroup) ?? { share: 0, held: 0 };
      byGroup.set(b.bankGroup, {
        share: group.share + b.minorUnits,
        held: group.held + b.balanceMinorUnits,
      });
    }

    let eligible = 0;
    let covered = 0;
    let totalHeld = 0;
    const byBankGroup: Array<{
      bankGroup: string;
      minorUnits: number;
      heldMinorUnits: number;
      protectedMinorUnits: number;
      aboveLimitMinorUnits: number;
    }> = [];
    for (const [bankGroup, { share: minorUnits, held }] of byGroup) {
      if (!Number.isSafeInteger(totalHeld + held))
        throw new Error("balance total exceeds safe integer range");
      const protectedMinorUnits = Math.min(minorUnits, rule.limitMinorUnits);
      eligible += minorUnits;
      covered += protectedMinorUnits;
      totalHeld += held;
      byBankGroup.push({
        bankGroup,
        minorUnits,
        heldMinorUnits: held,
        protectedMinorUnits,
        aboveLimitMinorUnits: minorUnits - protectedMinorUnits,
      });
    }

    const jointAccounts = balances
      .filter((b) => b.otherHolderIds.length > 0)
      .map((b) => ({
        accountId: b.accountId,
        bankGroup: b.bankGroup,
        productName: store.getProduct(b.productId)?.name ?? b.productId,
        balanceMinorUnits: b.balanceMinorUnits,
        yourShareMinorUnits: b.minorUnits,
        otherHoldersShareMinorUnits: b.balanceMinorUnits - b.minorUnits,
        otherHoldersWithinLimit: b.otherHolderIds.every(
          (id) => store.holderShareAtBank(id, b.bankGroup) <= rule.limitMinorUnits,
        ),
      }));

    return {
      eligible: { currency: "GBP", minorUnits: eligible },
      covered: { currency: "GBP", minorUnits: covered },
      uncovered: { currency: "GBP", minorUnits: eligible - covered },
      schemeVersion: rule.schemeVersion,
      limit: { currency: "GBP", minorUnits: rule.limitMinorUnits },
      limitEffectiveFrom: rule.effectiveFrom,
      previousLimit: {
        currency: "GBP",
        minorUnits: rule.previous.limitMinorUnits,
        until: rule.previous.until,
      },
      totalHeld: { currency: "GBP", minorUnits: totalHeld },
      jointAccounts: {
        basis: rule.jointAccountBasis,
        limitPerHolder: { currency: "GBP", minorUnits: rule.limitMinorUnits },
        accounts: jointAccounts,
      },
      byBankGroup,
    };
  }),
});

// ---------------------------------------------------------------------------
// getAvailableProducts / compareProducts — Lesson 48-style schema tools
// ---------------------------------------------------------------------------
/**
 * A product a partner bank lists on the platform (owner correction
 * 2026-11-06): the bank, not the platform, sets its rate, term or notice
 * and its deposit limits, and may close it to new money.
 */
const ProductSummary = z.object({
  productId: z.string(),
  bankGroup: z.string(),
  name: z.string(),
  annualRatePercent: z.number(),
  access: z.enum(["instant", "notice", "fixed"]),
  isa: z.boolean(),
  termMonths: z.number().int().nullable(),
  noticeDays: z.number().int().nullable(),
  minDepositMinorUnits: z.number().int().nonnegative(),
  maxDepositMinorUnits: z.number().int().positive(),
  openToNewMoney: z.boolean(),
});

export const getAvailableProducts = defineTool("getAvailableProducts", {
  source: "Partner banks' listings",
  description:
    "List the savings products partner banks list on the platform, each with its bank's terms.",
  input: z.object({}),
  output: z.array(ProductSummary),
  execute: withStore((_input, _ctx, store) =>
    store.listProducts().map((p) => ({
      productId: p.productId,
      bankGroup: p.bankGroup,
      name: p.name,
      annualRatePercent: p.annualRatePercent,
      access: p.access,
      isa: p.isa,
      termMonths: p.termMonths,
      noticeDays: p.noticeDays ?? null,
      minDepositMinorUnits: p.minDepositMinorUnits,
      maxDepositMinorUnits: p.maxDepositMinorUnits,
      openToNewMoney: p.openToNewMoney,
    })),
  ),
});

/** The four kinds of product a customer compares like with like: by access, with ISAs apart. */
export const ProductType = z.enum(["easy_access", "notice", "fixed_term", "cash_isa"]);
export type ProductType = z.infer<typeof ProductType>;
const TYPE_ORDER: ProductType[] = ["easy_access", "notice", "fixed_term", "cash_isa"];

export function productTypeOf(product: { access: string; isa: boolean }): ProductType {
  if (product.isa) return "cash_isa";
  if (product.access === "fixed") return "fixed_term";
  return product.access === "notice" ? "notice" : "easy_access";
}

const ComparedProduct = z.object({
  productId: z.string(),
  /** The partner bank that lists it and sets its terms. */
  bankGroup: z.string(),
  name: z.string(),
  type: ProductType,
  annualRatePercent: z.number(),
  termMonths: z.number().int().nullable(),
});

const HoldingComparison = z.object({
  accountId: z.string(),
  bankGroup: z.string(),
  productName: z.string(),
  ownership: z.enum(["sole", "joint"]),
  type: ProductType,
  /** The rate the customer's account pays; it keeps the rate it was opened on. */
  annualRatePercent: z.number(),
  /**
   * Every product of the same type listed by a partner bank that would take
   * this money (open to new money, the balance within its deposit limits),
   * highest rate first.
   */
  listedProducts: z.array(ComparedProduct),
  /**
   * Looking back over the last whole months (only when asOf is given): what
   * the account earned next to what the same balance would have earned in the
   * highest-rate listed product of its type, moving at the first moment a
   * real move was possible (the savings engine). Null when there is no such product.
   */
  hindsight: z
    .object({
      alternativeProductId: z.string(),
      alternativeName: z.string(),
      betterFrom: z.string().nullable(),
      movedOn: z.string().nullable(),
      months: z.array(
        z.object({
          month: z.string(),
          actualMinor: z.number().int(),
          alternativeMinor: z.number().int(),
        }),
      ),
      actualTotalMinor: z.number().int(),
      alternativeTotalMinor: z.number().int(),
    })
    .nullable(),
});

/** What limits a move out of an account of this product, for the savings engine. */
function accessRuleOf(
  product: { access: string; noticeDays?: number; termMonths: number | null },
  openedOn: string,
): AccessRule {
  if (product.access === "notice") return { kind: "notice", days: product.noticeDays ?? 0 };
  if (product.access === "fixed" && product.termMonths !== null) {
    return { kind: "fixed", maturesOn: addMonths(openedOn, product.termMonths) };
  }
  return { kind: "instant" };
}

const byRateDesc = (a: { annualRatePercent: number }, b: { annualRatePercent: number }) =>
  b.annualRatePercent - a.annualRatePercent;

/**
 * Two comparisons, both read-only facts (no ranking of what suits the
 * customer): "leading" is the highest-rate product of each type on the
 * platform; "holdings" puts each of the customer's accounts next to every
 * product of the same type listed by a partner bank.
 */
export const compareProducts = defineTool("compareProducts", {
  source: "Product catalogue and account records",
  description:
    "Compare savings products by type: basis 'leading' gives the highest-rate listed product of each type; basis 'holdings' puts each of the customer's accounts next to every platform product of the same type. Facts only, never a recommendation.",
  input: z.object({
    basis: z.enum(["leading", "holdings"]),
    /** Today, for the look back over the last six whole months; without it there is none. */
    asOf: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  }),
  output: z.object({
    basis: z.enum(["leading", "holdings"]),
    leading: z.array(ComparedProduct),
    holdings: z.array(HoldingComparison),
  }),
  execute: withStore((input, ctx, store) => {
    const listings = store.listProducts().filter((p) => p.openToNewMoney);
    const catalogue = listings.map((p) => ({
      productId: p.productId,
      bankGroup: p.bankGroup,
      name: p.name,
      type: productTypeOf(p),
      annualRatePercent: p.annualRatePercent,
      termMonths: p.termMonths,
    }));
    const leading = TYPE_ORDER.flatMap((type) => {
      const best = catalogue.filter((p) => p.type === type).sort(byRateDesc)[0];
      return best ? [best] : [];
    });
    if (input.basis === "leading") return { basis: "leading" as const, leading, holdings: [] };

    const holdings = store.getAccountsForCustomer(ctx.customerId).flatMap((account) => {
      const product = store.getProduct(account.productId);
      if (!product) return [];
      const type = productTypeOf(product);
      /**
       * Same type and, for a fixed term, the same term: every dimension the
       * same but the rate; and only where the bank would take this money
       * (its deposit limits; the old model had none, so a move a bank would
       * refuse could be shown as possible).
       */
      const takes = (id: string) => {
        const listed = listings.find((p) => p.productId === id);
        return (
          listed !== undefined &&
          account.balanceMinorUnits >= listed.minDepositMinorUnits &&
          account.balanceMinorUnits <= listed.maxDepositMinorUnits
        );
      };
      const listedProducts = catalogue
        .filter((p) => p.type === type && p.termMonths === product.termMonths && takes(p.productId))
        .sort(byRateDesc);
      const best = listedProducts[0];
      const bestProduct = best && store.getProduct(best.productId);
      const hindsightResult =
        input.asOf && bestProduct
          ? {
              alternativeProductId: bestProduct.productId,
              alternativeName: bestProduct.name,
              ...hindsight({
                balanceMinor: account.balanceMinorUnits,
                held: store.rateHistoryForAccount(account.accountId),
                access: accessRuleOf(product, account.openedOn),
                alternative: bestProduct.rateHistory,
                months: wholeMonthsBefore(input.asOf, 6),
              }),
            }
          : null;
      return [
        {
          accountId: account.accountId,
          bankGroup: account.bankGroup,
          productName: product.name,
          ownership: account.holderIds.length > 1 ? ("joint" as const) : ("sole" as const),
          type,
          annualRatePercent: account.annualRatePercent ?? product.annualRatePercent,
          listedProducts,
          hindsight: hindsightResult,
        },
      ];
    });
    return { basis: "holdings" as const, leading, holdings };
  }),
});

// ---------------------------------------------------------------------------
// getInterestHistory / getAccessTimeline — roadmap item 17's chart data.
// Both read facts the customer already has (interest paid, when each account
// can be reached); neither projects or ranks anything.
// ---------------------------------------------------------------------------
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "an ISO date, e.g. 2026-11-04");

const ChartAccount = z.object({
  accountId: z.string(),
  bankGroup: z.string(),
  productName: z.string(),
  ownership: z.enum(["sole", "joint"]),
});

const chartAccountOf =
  (store: SavingsStore) =>
  (account: { accountId: string; bankGroup: string; productId: string; holderIds: string[] }) => ({
    accountId: account.accountId,
    bankGroup: account.bankGroup,
    productName: store.getProduct(account.productId)?.name ?? account.productId,
    ownership: account.holderIds.length > 1 ? ("joint" as const) : ("sole" as const),
  });

/** The `count` whole months before the month of `asOf`, oldest first: "2026-11-04", 2 -> ["2026-09", "2026-10"]. */
export function wholeMonthsBefore(asOf: string, count: number): string[] {
  const start = new Date(`${asOf.slice(0, 7)}-01T00:00:00Z`);
  return Array.from({ length: count }, (_, i) => {
    const month = new Date(start);
    month.setUTCMonth(start.getUTCMonth() - (count - i));
    return month.toISOString().slice(0, 7);
  });
}

export const getInterestHistory = defineTool("getInterestHistory", {
  source: "Interest records",
  description:
    "Interest paid into the customer's accounts in each of the last whole months before asOf, per month and per account. Past facts only.",
  input: z.object({ asOf: IsoDate, months: z.number().int().min(1).max(12).default(6) }),
  output: z.object({
    accounts: z.array(ChartAccount),
    months: z.array(
      z.object({
        month: z.string(),
        totalMinorUnits: z.number().int().nonnegative(),
        byAccount: z.array(z.object({ accountId: z.string(), minorUnits: z.number().int() })),
      }),
    ),
    totalMinorUnits: z.number().int().nonnegative(),
  }),
  execute: withStore((input, ctx, store) => {
    const months = wholeMonthsBefore(input.asOf, input.months ?? 6);
    const credits = store.listInterestCredits(ctx.customerId, months);
    const byMonth = months.map((month) => {
      const inMonth = credits.filter((credit) => credit.month === month);
      return {
        month,
        totalMinorUnits: inMonth.reduce((sum, credit) => sum + credit.minorUnits, 0),
        byAccount: inMonth.map(({ accountId, minorUnits }) => ({ accountId, minorUnits })),
      };
    });
    return {
      accounts: store.getAccountsForCustomer(ctx.customerId).map(chartAccountOf(store)),
      months: byMonth,
      totalMinorUnits: byMonth.reduce((sum, month) => sum + month.totalMinorUnits, 0),
    };
  }),
});

export const getAccessTimeline = defineTool("getAccessTimeline", {
  source: "Account records and the product catalogue",
  description:
    "When the money in each of the customer's accounts can be withdrawn, counted from asOf: instant access now, a notice account once its notice (given on asOf) has run, a fixed term on its maturity date.",
  input: z.object({ asOf: IsoDate }),
  output: z.array(
    ChartAccount.extend({
      balance: z.object({ currency: z.literal("GBP"), minorUnits: z.number().int().nonnegative() }),
      access: z.enum(["instant", "notice", "fixed"]),
      /** The first day the whole balance can be withdrawn. */
      availableOn: IsoDate,
      noticeDays: z.number().int().nullable(),
      maturesOn: IsoDate.nullable(),
    }),
  ),
  execute: withStore((input, ctx, store) =>
    store
      .getAccountsForCustomer(ctx.customerId)
      .flatMap((account) => {
        const product = store.getProduct(account.productId);
        if (!product) return [];
        const noticeDays = product.access === "notice" ? (product.noticeDays ?? 0) : null;
        const maturesOn =
          product.access === "fixed" && product.termMonths !== null
            ? addMonths(account.openedOn, product.termMonths)
            : null;
        let availableOn = input.asOf;
        if (noticeDays !== null) availableOn = addDays(input.asOf, noticeDays);
        // A matured fixed term has already moved to easy access (see the maturity FAQ).
        if (maturesOn !== null && maturesOn > input.asOf) availableOn = maturesOn;
        return [
          {
            ...chartAccountOf(store)(account),
            balance: { currency: account.currency, minorUnits: account.balanceMinorUnits },
            access: product.access,
            availableOn,
            noticeDays,
            maturesOn,
          },
        ];
      })
      .sort((a, b) => a.availableOn.localeCompare(b.availableOn)),
  ),
});

function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// searchFaq — Lesson 4-style grounded search (search THEN answer)
// ---------------------------------------------------------------------------
const FaqResult = z.object({ faqId: z.string(), title: z.string(), excerpt: z.string() });

export const searchFaq = defineTool("searchFaq", {
  source: "Approved FAQ passages",
  description:
    "Search approved FAQ passages and return citations. Eunomia must answer only from these results.",
  input: z.object({
    query: z.string().min(2).max(300),
    limit: z.number().int().min(1).max(5).default(3),
  }),
  output: z.array(FaqResult),
  // The built-in passages are the core's, the same for every platform: never the platform's data.
  execute: (input, ctx) =>
    ctx.faqSearch
      ? ctx.faqSearch(input.query, input.limit ?? 3)
      : mockStore
          .searchFaq(input.query, input.limit ?? 3)
          .map((f) => ({ faqId: f.faqId, title: f.title, excerpt: f.body })),
});

// ---------------------------------------------------------------------------
// getPortfolioOptimisation — production-shaped cash-allocation helper.
// Requires explicit customer consent + risk profile.
// ---------------------------------------------------------------------------
const RiskProfile = z.enum(["conservative", "balanced", "growth"]);

const PortfolioAllocation = z.object({
  bankGroup: z.string(),
  productId: z.string(),
  allocationMinorUnits: z.number().int().nonnegative(),
  annualRatePercent: z.number().nonnegative(),
  expectedMonthlyInterestMinorUnits: z.number().int().nonnegative(),
  rationale: z.string(),
});

export const getPortfolioOptimisation = defineTool("getPortfolioOptimisation", {
  source: "Account records, product catalogue and protection rules",
  description:
    "Build a savings allocation plan for the authenticated customer. Requires explicit consent and risk profile.",
  input: z.object({
    customerConsented: z.literal(true),
    riskProfile: RiskProfile,
    includeIsa: z.boolean().default(false),
  }),
  output: z.object({
    riskProfile: RiskProfile,
    includeIsa: z.boolean(),
    totalInvestableMinorUnits: z.number().int().nonnegative(),
    projectedMonthlyInterestMinorUnits: z.number().int().nonnegative(),
    allocations: z.array(PortfolioAllocation),
    constraints: z.array(z.string()),
  }),
  execute: withStore((input, ctx, store) => {
    const accounts = store.getAccountsForCustomer(ctx.customerId);
    const totalInvestableMinorUnits = accounts.reduce((sum, a) => sum + a.balanceMinorUnits, 0);
    if (totalInvestableMinorUnits <= 0) {
      return {
        riskProfile: input.riskProfile,
        includeIsa: input.includeIsa,
        totalInvestableMinorUnits: 0,
        projectedMonthlyInterestMinorUnits: 0,
        allocations: [],
        constraints: ["No investable balance found for this customer."],
      };
    }

    const weightByRisk: Record<
      z.infer<typeof RiskProfile>,
      Record<"instant" | "notice" | "fixed", number>
    > = {
      conservative: { instant: 0.6, notice: 0.3, fixed: 0.1 },
      balanced: { instant: 0.35, notice: 0.35, fixed: 0.3 },
      growth: { instant: 0.15, notice: 0.3, fixed: 0.55 },
    };

    const rawByProduct = new Map<string, number>();
    for (const account of accounts) {
      const product = store.getProduct(account.productId);
      if (!product) continue;
      const weight = weightByRisk[input.riskProfile][product.access];
      rawByProduct.set(
        account.productId,
        (rawByProduct.get(account.productId) ?? 0) + weight * account.balanceMinorUnits,
      );
    }

    const weightSum = Array.from(rawByProduct.values()).reduce((a, b) => a + b, 0);
    const allocations: Array<z.infer<typeof PortfolioAllocation>> = [];
    for (const [productId, weighted] of rawByProduct.entries()) {
      const account = accounts.find((a) => a.productId === productId);
      const product = store.getProduct(productId);
      if (!account || !product) continue;

      const allocationMinorUnits =
        weightSum > 0
          ? Math.floor((weighted / weightSum) * totalInvestableMinorUnits)
          : Math.floor(totalInvestableMinorUnits / rawByProduct.size);
      const expectedMonthlyInterestMinorUnits = Math.floor(
        (allocationMinorUnits * (product.annualRatePercent / 100)) / 12,
      );
      allocations.push({
        bankGroup: account.bankGroup,
        productId,
        allocationMinorUnits,
        annualRatePercent: product.annualRatePercent,
        expectedMonthlyInterestMinorUnits,
        rationale: `${product.access} access bucket for ${input.riskProfile} risk profile.`,
      });
    }

    const rule = mockStore.currentProtectionRule();
    const exposureByGroup = new Map<string, number>();
    for (const allocation of allocations) {
      exposureByGroup.set(
        allocation.bankGroup,
        (exposureByGroup.get(allocation.bankGroup) ?? 0) + allocation.allocationMinorUnits,
      );
    }

    const constraints = [
      "Projection is indicative, not regulated advice.",
      "FSCS coverage is capped per customer per banking group.",
      "Customer consent and risk profile are required before optimisation.",
      input.includeIsa
        ? "ISA preference included in recommendation context; customer-specific eligibility still needs final verification."
        : "ISA wrapper excluded by request.",
    ];

    for (const [bankGroup, exposure] of exposureByGroup.entries()) {
      if (exposure > rule.limitMinorUnits) {
        constraints.push(
          `${bankGroup} exposure £${(exposure / 100).toFixed(2)} exceeds protection limit £${(rule.limitMinorUnits / 100).toFixed(2)}.`,
        );
      }
    }

    const projectedMonthlyInterestMinorUnits = allocations.reduce(
      (sum, allocation) => sum + allocation.expectedMonthlyInterestMinorUnits,
      0,
    );

    return {
      riskProfile: input.riskProfile,
      includeIsa: input.includeIsa,
      totalInvestableMinorUnits,
      projectedMonthlyInterestMinorUnits,
      allocations,
      constraints,
    };
  }),
});

export const eunomiaTools = {
  getAccountDetails,
  getFscsCoverage,
  getAvailableProducts,
  compareProducts,
  getInterestHistory,
  getAccessTimeline,
  searchFaq,
  getPortfolioOptimisation,
} as const;

export type EunomiaToolName = keyof typeof eunomiaTools;
