import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { interestBetween, monthBounds, type RatePeriod } from "@eunomia/savings-engine";
import { z } from "zod";

/**
 * In-memory mock data standing in for Eunomia's real account/product services.
 * Nothing here calls a network or a model — it is deterministic and free to run.
 */

export interface Account {
  /** Every customer who holds the account; more than one means a joint account. */
  holderIds: string[];
  bankGroup: string;
  accountId: string;
  productId: string;
  balanceMinorUnits: number;
  currency: "GBP";
  /**
   * The rate this account pays. An account keeps the rate it was opened on,
   * so it can differ from the product's rate today; missing means it pays
   * the product's current rate. Fictional figures.
   */
  annualRatePercent?: number;
  /** The day the account was opened (fictional); a fixed-term account matures its term later. */
  openedOn: string;
  /**
   * The account's own rate over time, when its provider changed it after
   * opening (oldest first; the last is today's rate). Missing: it follows its
   * product's history, or for a fixed term the rate it opened on.
   */
  rateHistory?: RatePeriod[];
}

/**
 * A savings product a partner bank lists on the platform (owner correction
 * 2026-11-06): the bank sets its rate, term or notice, minimum and maximum
 * deposit, and whether it takes new money; the platform only lists it and
 * moves the customer's money. Fictional banks and figures.
 */
export interface Product {
  productId: string;
  /** The partner bank that offers it and sets its terms. */
  bankGroup: string;
  name: string;
  annualRatePercent: number;
  termMonths: number | null;
  access: "instant" | "notice" | "fixed";
  /** Days of notice before a withdrawal is paid; only notice products have one. */
  noticeDays?: number;
  /**
   * Set when the bank lets a customer give notice on part of the balance;
   * absent: notice is for the whole balance only. Only notice products have
   * it. Pence: the smallest part, and what must stay in the account after it.
   */
  partialNotice?: { minWithdrawalMinorUnits: number; minRemainingMinorUnits: number };
  isa: boolean;
  /** The product's rate over time (oldest first; the last is annualRatePercent). Fictional. */
  rateHistory: RatePeriod[];
  /** The bank's smallest and largest deposit, in pence. */
  minDepositMinorUnits: number;
  maxDepositMinorUnits: number;
  /** False when the bank has closed it to new money (it stays listed for holders). */
  openToNewMoney: boolean;
}

/** Interest paid into one account in one calendar month. */
export interface InterestCredit {
  accountId: string;
  /** "2026-10" */
  month: string;
  minorUnits: number;
}

export interface FaqEntry {
  faqId: string;
  title: string;
  body: string;
}

/**
 * The fictional data itself is the savings domain's, not code
 * (`domains/savings/sample-data/`, docs/installation-extraction.md, fix 6):
 * accounts, the partner banks' products and the three built-in passages.
 * Each file is checked when this module loads; one that fails throws, so the
 * API never starts on data it has not checked. Keys starting with "_" are
 * notes for people.
 */
export const SAMPLE_DATA_DIR = new URL("../../../domains/savings/sample-data/", import.meta.url);
/**
 * The installations' folder: EUNOMIA_CLIENTS_DIR when set (the same setting
 * the API reads, apps/api/src/dev/labels.ts), else the repo's `clients/`.
 */
export const CLIENTS_DIR = process.env.EUNOMIA_CLIENTS_DIR?.trim()
  ? pathToFileURL(`${resolve(process.env.EUNOMIA_CLIENTS_DIR.trim())}/`)
  : new URL("../../../clients/", import.meta.url);
const SAMPLE_FILES = ["accounts", "products", "faqs"] as const;
type SampleFile = (typeof SAMPLE_FILES)[number];

/**
 * Where each sample-data file is read from for an installation: the
 * platform's own (`clients/<id>/sample-data/<file>.json`) when it has one,
 * else the savings domain's, file by file, the same rule as test profiles.
 * The installation is EUNOMIA_INSTALLATION, as the API reads it ("eunomia"
 * when unset).
 */
export function sampleDataFiles(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: URL = CLIENTS_DIR,
  domainDir: URL = SAMPLE_DATA_DIR,
): Record<SampleFile, URL> {
  const installation = env.EUNOMIA_INSTALLATION?.trim() || "eunomia";
  return Object.fromEntries(
    SAMPLE_FILES.map((name) => {
      const own = new URL(`${installation}/sample-data/${name}.json`, clientsDir);
      return [name, existsSync(own) ? own : new URL(`${name}.json`, domainDir)];
    }),
  ) as Record<SampleFile, URL>;
}

const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const RatePeriodSchema = z.object({ from: ISO_DATE, ratePercent: z.number().nonnegative() });
const Pence = z.number().int();

const AccountSchema = z.object({
  holderIds: z.array(z.string().min(1)).min(1),
  bankGroup: z.string().min(1),
  accountId: z.string().min(1),
  productId: z.string().min(1),
  balanceMinorUnits: Pence.nonnegative(),
  currency: z.literal("GBP"),
  annualRatePercent: z.number().nonnegative().optional(),
  openedOn: ISO_DATE,
  rateHistory: z.array(RatePeriodSchema).min(1).optional(),
});
const ProductSchema = z.object({
  productId: z.string().min(1),
  bankGroup: z.string().min(1),
  name: z.string().min(1),
  annualRatePercent: z.number().nonnegative(),
  termMonths: z.number().int().positive().nullable(),
  access: z.enum(["instant", "notice", "fixed"]),
  noticeDays: z.number().int().positive().optional(),
  partialNotice: z
    .object({
      minWithdrawalMinorUnits: Pence.positive(),
      minRemainingMinorUnits: Pence.nonnegative(),
    })
    .optional(),
  isa: z.boolean(),
  rateHistory: z.array(RatePeriodSchema).min(1),
  minDepositMinorUnits: Pence.nonnegative(),
  maxDepositMinorUnits: Pence.positive(),
  openToNewMoney: z.boolean(),
});
const FaqEntrySchema = z.object({
  faqId: z.string().min(1),
  title: z.string().min(1),
  body: z.string().min(1),
});

const withoutNotes = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(withoutNotes)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([key]) => !key.startsWith("_"))
            .map(([k, v]) => [k, withoutNotes(v)]),
        )
      : value;

/** One sample-data file's list, checked item by item; throws with every problem when it fails. */
export function loadSampleList<T>(
  name: string,
  schema: z.ZodType<T>,
  file: URL = new URL(`${name}.json`, SAMPLE_DATA_DIR),
): T[] {
  const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const checked = z.array(schema).safeParse(withoutNotes(raw[name]));
  if (!checked.success) {
    throw new Error(
      `${file.pathname} fails its check: ${checked.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  return checked.data;
}

const duplicates = (ids: string[]) => ids.filter((id, i) => ids.indexOf(id) !== i);

/** What links the files must hold: every account's product exists, ids are unique, and limits make sense. */
export function sampleDataProblems(data: {
  accounts: Account[];
  products: Product[];
  faqs: FaqEntry[];
}): string[] {
  const problems: string[] = [];
  const productIds = new Set(data.products.map((p) => p.productId));
  for (const id of duplicates(data.accounts.map((a) => a.accountId)))
    problems.push(`account ${id} twice`);
  for (const id of duplicates(data.products.map((p) => p.productId)))
    problems.push(`product ${id} twice`);
  for (const id of duplicates(data.faqs.map((f) => f.faqId))) problems.push(`passage ${id} twice`);
  for (const a of data.accounts)
    if (!productIds.has(a.productId))
      problems.push(`account ${a.accountId}: no product ${a.productId}`);
  for (const p of data.products) {
    if (p.minDepositMinorUnits > p.maxDepositMinorUnits)
      problems.push(`product ${p.productId}: minimum deposit above maximum`);
    if (p.access === "notice" && p.noticeDays === undefined)
      problems.push(`product ${p.productId}: a notice product with no notice days`);
    if (p.partialNotice && p.access !== "notice")
      problems.push(
        `product ${p.productId}: notice on part of a balance, but not a notice product`,
      );
    if (p.rateHistory.at(-1)?.ratePercent !== p.annualRatePercent)
      problems.push(`product ${p.productId}: its rate history does not end at its rate`);
  }
  return problems;
}

/** An installation's sample data, each file checked and then the links between them; throws when any fails. */
export function loadSampleData(files: Record<SampleFile, URL> = sampleDataFiles()) {
  const data = {
    accounts: loadSampleList<Account>("accounts", AccountSchema, files.accounts),
    products: loadSampleList<Product>("products", ProductSchema, files.products),
    faqs: loadSampleList<FaqEntry>("faqs", FaqEntrySchema, files.faqs),
  };
  const problems = sampleDataProblems(data);
  if (problems.length) throw new Error(`savings sample data: ${problems.join("; ")}`);
  return data;
}

/**
 * The current depositor-protection scheme rule: data in the savings domain
 * (`domains/savings/protection-rule.json`, fix 6), never from the model and
 * no longer in code. For a joint account the limit applies to each eligible
 * holder's share, so the rule says so as data instead of leaving a model to
 * work out a total. Read and checked on first use; a file that fails its
 * check throws, so a coverage answer fails closed instead of using a guess.
 */
export const PROTECTION_RULE_FILE = new URL(
  "../../../domains/savings/protection-rule.json",
  import.meta.url,
);

export const ProtectionRuleSchema = z.object({
  schemeVersion: z.string().min(1),
  limitMinorUnits: z.number().int().positive(),
  jointAccountBasis: z.literal("per_eligible_holder"),
  /** When this limit took effect, so "current" and "since when" are answered from data. */
  effectiveFrom: ISO_DATE,
  /** The limit it replaced; the right answer to "what was it before?", never a current figure. */
  previous: z.object({ limitMinorUnits: z.number().int().positive(), until: ISO_DATE }),
});
export type ProtectionRule = z.infer<typeof ProtectionRuleSchema>;

/** Reads and checks a protection rule file; throws with every problem when it fails. */
export function loadProtectionRule(file: URL | string = PROTECTION_RULE_FILE): ProtectionRule {
  const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const { _note: _ignored, ...rule } = raw;
  const checked = ProtectionRuleSchema.safeParse(rule);
  if (!checked.success) {
    throw new Error(
      `protection rule ${String(file)} fails its check: ${checked.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  if (checked.data.previous.until >= checked.data.effectiveFrom) {
    throw new Error(`protection rule ${String(file)}: previous.until must be before effectiveFrom`);
  }
  return checked.data;
}

let protectionRule: ProtectionRule | null = null;

/**
 * An account's rate over time: its own recorded history if its provider
 * changed it; a fixed term keeps the product's rate on the day it opened;
 * otherwise it pays its product's rate as that changes.
 */
function accountRateHistory(account: Account, product: Product): RatePeriod[] {
  if (account.rateHistory) return account.rateHistory;
  if (product.access === "fixed") {
    const opened = product.rateHistory.filter((p) => p.from <= account.openedOn).at(-1);
    return [
      { from: account.openedOn, ratePercent: opened?.ratePercent ?? product.annualRatePercent },
    ];
  }
  return product.rateHistory;
}

/** "2026-03-15" plus 12 months -> "2027-03-15" (UTC, ISO dates). */
export function addMonths(isoDate: string, months: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 10);
}

/**
 * The version of this fictional data set, quoted in every answer's evidence.
 * Change it whenever the accounts, products or rules below change, so an
 * answer can be traced to the data it was built from.
 */
export const MOCK_DATA_VERSION = "mock-data-2026-11-27.1";

/** Words of four letters or more that ask a question rather than name its subject. */
const FAQ_STOP_WORDS = new Set([
  "what",
  "when",
  "where",
  "which",
  "there",
  "their",
  "about",
  "does",
  "have",
  "with",
  "from",
  "this",
  "that",
  "your",
  "will",
  "would",
  "should",
  "could",
  "into",
  "they",
  "them",
  "then",
  "than",
  "been",
  "were",
  "also",
  "some",
  "more",
  "only",
  "just",
  "like",
  "much",
  "many",
  "here",
  "tell",
  "please",
  "know",
  "want",
  "need",
]);

/** The savings data the tools read: what a turn sees of accounts, products and passages. */
/**
 * One joint holder's own total at one banking group: what counts toward
 * their protection limit there (their sole balances plus their share of
 * joint ones). A platform's system sends one for every other holder of the
 * signed customer's joint accounts, at that account's bank (owner,
 * 2026-11-26), because it answers for the signed customer only and cannot
 * send that person's accounts. It is used in the coverage check and never
 * shown: the customer reads only whether each holder stays within the limit.
 */
export interface CoHolderTotal {
  holderId: string;
  bankGroup: string;
  minorUnits: number;
}

export const CoHolderTotalSchema = z.object({
  holderId: z.string().min(1),
  bankGroup: z.string().min(1),
  minorUnits: Pence.nonnegative(),
});

export interface SavingsData {
  accounts: Account[];
  products: Product[];
  faqs: FaqEntry[];
  /** From a platform's system; none: every holder's accounts are in `accounts` (the sample data). */
  coHolderTotals?: CoHolderTotal[];
  /**
   * The interest the platform actually credited, per account and month;
   * none: worked out from each account's rate history. When sent, it is the
   * record: a month with no credit for an account is one where nothing was
   * paid in (an account that pays interest yearly credits once a year).
   */
  interestCredits?: InterestCredit[];
}

export const InterestCreditSchema = z.object({
  accountId: z.string().min(1),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "a month as YYYY-MM"),
  minorUnits: Pence.nonnegative(),
});

/**
 * What a platform's interest credits must hold: each for one of the signed
 * customer's accounts it sent, at most one per account and month.
 */
export function interestCreditProblems(accounts: Account[], credits: InterestCredit[]): string[] {
  const problems: string[] = [];
  const sent = new Set(accounts.map((a) => a.accountId));
  const seen = new Set<string>();
  for (const credit of credits) {
    const k = `${credit.accountId} in ${credit.month}`;
    if (!sent.has(credit.accountId))
      problems.push(`interest credit for ${credit.accountId}: not one of the accounts sent`);
    if (seen.has(k)) problems.push(`interest credit for ${k} twice`);
    seen.add(k);
  }
  return problems;
}

const holderAtBank = (holderId: string, bankGroup: string) => `${holderId} at ${bankGroup}`;

/**
 * What a platform's data for one signed customer must hold besides the
 * files' own checks: a total for every other holder of each joint account,
 * at that account's bank, once, and never below what that joint account
 * alone gives them there.
 */
export function coHolderTotalProblems(
  customerId: string,
  accounts: Account[],
  totals: CoHolderTotal[],
): string[] {
  const problems: string[] = [];
  const key = holderAtBank;
  const given = new Map<string, number>();
  for (const total of totals) {
    const k = key(total.holderId, total.bankGroup);
    if (given.has(k)) problems.push(`co-holder total for ${k} twice`);
    given.set(k, total.minorUnits);
  }
  const jointShares = new Map<string, number>();
  for (const a of accounts) {
    if (!a.holderIds.includes(customerId)) continue;
    const share = Math.floor(a.balanceMinorUnits / a.holderIds.length);
    for (const holderId of a.holderIds.filter((id) => id !== customerId)) {
      const k = key(holderId, a.bankGroup);
      jointShares.set(k, (jointShares.get(k) ?? 0) + share);
    }
  }
  for (const [k, share] of jointShares) {
    const total = given.get(k);
    if (total === undefined) problems.push(`no co-holder total for ${k}`);
    else if (total < share) problems.push(`co-holder total for ${k} is below their joint share`);
  }
  return problems;
}

const issuesOf = (error: z.ZodError) =>
  error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);

const PlatformAccountsReply = z.object({
  accounts: z.array(AccountSchema),
  coHolderTotals: z.array(CoHolderTotalSchema).default([]),
  interestCredits: z.array(InterestCreditSchema).optional(),
});
const PlatformProductsReply = z.object({ products: z.array(ProductSchema) });

/**
 * A platform's own savings data for one signed customer (fix 6): the
 * replies of its two reads (`listAccounts`, `listProducts`), checked like
 * the sample files, then for what only a platform's reply can get wrong:
 * an account the signed customer does not hold, or a co-holder's total
 * missing. Throws listing every problem (ids only, never a balance), so a
 * tool fails closed instead of answering from half the facts. Fields the
 * schemas do not name are dropped, never kept. The built-in passages are
 * the core's, so a platform sends none.
 */
export function platformSavingsData(
  customerId: string,
  replies: { accounts: unknown; products: unknown },
): SavingsData {
  const accounts = PlatformAccountsReply.safeParse(replies.accounts);
  const products = PlatformProductsReply.safeParse(replies.products);
  const problems = [
    ...(accounts.success ? [] : issuesOf(accounts.error).map((i) => `listAccounts ${i}`)),
    ...(products.success ? [] : issuesOf(products.error).map((i) => `listProducts ${i}`)),
  ];
  if (accounts.success && products.success) {
    const data = {
      accounts: accounts.data.accounts as Account[],
      products: products.data.products as Product[],
      faqs: [] as FaqEntry[],
    };
    for (const a of data.accounts)
      if (!a.holderIds.includes(customerId))
        problems.push(`account ${a.accountId}: not held by the signed customer`);
    problems.push(...sampleDataProblems(data));
    problems.push(
      ...coHolderTotalProblems(customerId, data.accounts, accounts.data.coHolderTotals),
    );
    const credits = accounts.data.interestCredits;
    if (credits) problems.push(...interestCreditProblems(data.accounts, credits));
    if (problems.length === 0) {
      return {
        ...data,
        coHolderTotals: accounts.data.coHolderTotals,
        ...(credits ? { interestCredits: credits } : {}),
      };
    }
  }
  throw new Error(`platform savings data: ${problems.join("; ")}`);
}

/**
 * The savings reads over one set of data: the files today, or what a
 * platform's own system sent for one turn (fix 6). Every rule (protection
 * shares, rate history, interest) is applied here, over whatever data it is
 * given, so a platform sends facts and never answers.
 */
export function savingsStore({
  accounts,
  products,
  faqs,
  coHolderTotals,
  interestCredits,
}: SavingsData) {
  const sentTotals = coHolderTotals
    ? new Map(coHolderTotals.map((t) => [`${t.holderId}\u0000${t.bankGroup}`, t.minorUnits]))
    : null;
  return {
    /**
     * One holder's own share at one bank, toward their protection limit:
     * the platform's figure when it sent its data (a missing one throws, so
     * the check fails closed), otherwise worked out from the accounts here.
     */
    holderShareAtBank(holderId: string, bankGroup: string): number {
      if (sentTotals) {
        const total = sentTotals.get(`${holderId}\u0000${bankGroup}`);
        if (total === undefined)
          throw new Error(`no co-holder total for ${holderId} at ${bankGroup}`);
        return total;
      }
      return accounts
        .filter((a) => a.holderIds.includes(holderId) && a.bankGroup === bankGroup)
        .reduce((sum, a) => sum + Math.floor(a.balanceMinorUnits / a.holderIds.length), 0);
    },

    listEligibleBalancesForCustomer(customerId: string): Array<{
      accountId: string;
      productId: string;
      bankGroup: string;
      /** This customer's share: what counts toward their own protection limit. */
      minorUnits: number;
      /** The whole balance, as the customer sees it in their account summary. */
      balanceMinorUnits: number;
      /** The other holders of a joint account; empty for a sole account. */
      otherHolderIds: string[];
      currency: "GBP";
    }> {
      return accounts
        .filter((a) => a.holderIds.includes(customerId))
        .map((a) => ({
          accountId: a.accountId,
          productId: a.productId,
          bankGroup: a.bankGroup,
          // Deposit protection applies per person, so a joint balance counts at each holder's share.
          minorUnits: Math.floor(a.balanceMinorUnits / a.holderIds.length),
          balanceMinorUnits: a.balanceMinorUnits,
          otherHolderIds: a.holderIds.filter((id) => id !== customerId),
          currency: a.currency,
        }));
    },

    currentProtectionRule(): ProtectionRule {
      protectionRule ??= loadProtectionRule();
      return protectionRule;
    },

    getAccountsForCustomer(customerId: string): Account[] {
      return accounts.filter((a) => a.holderIds.includes(customerId));
    },

    /**
     * Interest paid into the customer's accounts in the given months ("2026-10").
     * Fictional history: interest built daily at the rate in force each day
     * (the account's rate history), for every whole month the account was
     * open, with the balance held as it is today. A real service would read
     * the interest actually paid.
     */
    listInterestCredits(customerId: string, months: string[]): InterestCredit[] {
      // The platform's own record, when it sent one: what was paid, not what the rates imply.
      if (interestCredits) {
        const held = new Set(
          accounts.filter((a) => a.holderIds.includes(customerId)).map((a) => a.accountId),
        );
        return months.flatMap((month) =>
          interestCredits
            .filter((credit) => credit.month === month && held.has(credit.accountId))
            .map((credit) => ({ ...credit })),
        );
      }
      return accounts
        .filter((a) => a.holderIds.includes(customerId))
        .flatMap((account) => {
          const product = products.find((p) => p.productId === account.productId);
          if (!product) return [];
          const history = accountRateHistory(account, product);
          const matured =
            product.termMonths === null ? null : addMonths(account.openedOn, product.termMonths);
          return months
            .filter((month) => account.openedOn < `${month}-01`)
            .filter((month) => matured === null || matured > `${month}-31`)
            .map((month) => {
              const { from, to } = monthBounds(month);
              return {
                accountId: account.accountId,
                month,
                // Daily, at the rate in force each day (the savings engine), so a mid-month cut counts from its day.
                minorUnits: interestBetween(account.balanceMinorUnits, history, from, to),
              };
            });
        });
    },

    /** The account's rate over time: its own history, its fixed rate, or its product's. */
    rateHistoryForAccount(accountId: string): RatePeriod[] {
      const account = accounts.find((a) => a.accountId === accountId);
      const product = account && products.find((p) => p.productId === account.productId);
      return account && product ? accountRateHistory(account, product) : [];
    },

    getProduct(productId: string): Product | undefined {
      return products.find((p) => p.productId === productId);
    },

    listProducts(): Product[] {
      // A copy, so a caller that sorts or edits the result cannot reorder the shared store.
      return [...products];
    },

    searchFaq(query: string, limit: number): FaqEntry[] {
      // Keyword-overlap matching, not exact substring — a real search would use
      // embeddings (Lesson 4's RAG pattern); this stays dependency-free for the demo.
      // Question words ("what", "does") match every title, so only content words count.
      const words = query
        .toLowerCase()
        .split(/\W+/)
        .filter((w) => w.length > 3 && !FAQ_STOP_WORDS.has(w));
      const scored = faqs
        .map((f) => {
          const haystack = `${f.title} ${f.body}`.toLowerCase();
          const score = words.filter((w) => haystack.includes(w)).length;
          return { entry: f, score };
        })
        .filter((s) => s.score > 0)
        .sort((a, b) => b.score - a.score);
      // A passage far weaker than the best match is noise beside it, not a second answer.
      const best = scored[0]?.score ?? 0;
      return scored
        .filter((s) => s.score * 2 >= best)
        .slice(0, limit)
        .map((s) => s.entry);
    },
  };
}

export type SavingsStore = ReturnType<typeof savingsStore>;

/** The installation's sample data, read when the tools load; tests may replace a method on it. */
export const mockStore: SavingsStore = savingsStore(loadSampleData());
