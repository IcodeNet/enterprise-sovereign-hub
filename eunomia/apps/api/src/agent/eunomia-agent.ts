/**
 * Eunomia execution path:
 * - classify intent through a provider adapter (OpenAI when configured),
 * - fall back to deterministic rules on provider failure,
 * - run one typed tool and render a bounded reply.
 */
import type { TurnFact } from "../shared/turn-facts.js";
import {
  getAccountDetails,
  getAvailableProducts,
  getFscsCoverage,
  compareProducts,
  getAccessTimeline,
  getInterestHistory,
  searchFaq,
  eunomiaTools,
  MOCK_DATA_VERSION,
  type EunomiaToolName,
  type ToolContext,
} from "@eunomia/tools";
import {
  classifyIntent,
  isFollowUp,
  LIMIT_ASKED,
  OWN_RATE_QUESTION,
  PERSONAL_CUE,
  type Intent,
} from "./intent-classifier.js";
import { evaluateIntentPolicy } from "./action-policy.js";
import {
  aboutReply,
  assistantProfileFromEnv,
  cannotHelpReply,
  identityLine,
} from "./assistant-profile.js";
import { CUSTOMER_QUESTIONS, questionPill } from "./customer-questions.js";
import {
  evaluateToolAuthority,
  type ToolAuthorityDecision,
  type ToolName,
} from "./tool-authority-policy.js";

export interface ToolHint {
  id: string;
  label: string;
  prompt: string;
}

export interface ToolResult {
  title: string;
  rows: Array<{ label: string; value: string }>;
  /** Where the rows came from; every result a tool produced carries it (run-tool checks). */
  evidence?: Evidence;
  /** A picture of the same figures; the rows stay as its table view. */
  chart?: ToolChart;
  /** The same facts laid out side by side; every figure in it is also in the rows. */
  table?: ToolTable;
}

/** Columns of like-for-like facts, e.g. the customer's account next to a product a bank lists. */
export interface ToolTable {
  columns: string[];
  rows: Array<{ label: string; cells: string[] }>;
}

/**
 * One evidence shape for every tool (roadmap item 2): the values are the
 * rows; this says where they came from, when they were read, which version
 * of the data they belong to, and what they do and do not cover. Taken from
 * the tool, never written by a model.
 */
export interface Evidence {
  tool: string;
  source: string;
  /** When the data was read (ISO time). */
  asOf: string;
  version: string;
  notes: string[];
}

/** What each tool's data covers, said once per tool so every answer from it says the same. */
const COVERAGE_NOTES: Record<EunomiaToolName, string[]> = {
  getAccountDetails: ["Balances as held today; a joint account shows its whole balance."],
  getFscsCoverage: ["Worked out per person and per banking group under the rule named here."],
  getAvailableProducts: ["Rates as each product pays today."],
  compareProducts: [
    "Rates as each pays today; a held account keeps the rate it was opened on.",
    "Facts about each product, not a recommendation.",
  ],
  getInterestHistory: [
    "Whole calendar months only.",
    "Demo data: worked out from today's balances and rates, not read from payment records.",
  ],
  getAccessTimeline: ["A notice account's date counts its notice from today."],
  searchFaq: ["Approved FAQ passages only."],
  getPortfolioOptimisation: ["An illustration, not advice."],
};

export function evidenceFor(tool: EunomiaToolName, extraNotes: string[] = []): Evidence {
  return {
    tool,
    source: eunomiaTools[tool].source,
    asOf: new Date().toISOString(),
    version: MOCK_DATA_VERSION,
    notes: [...COVERAGE_NOTES[tool], ...extraNotes],
  };
}

/**
 * Bars of one measure (roadmap item 17). Every bar's figure is also in the
 * rows, so the grounding check and a screen reader see what the chart shows.
 */
export type ToolChart =
  | {
      kind: "bars";
      /** What a bar's length measures, e.g. "Interest paid in each month". */
      measure: string;
      bars: Array<{ label: string; value: number; display: string }>;
    }
  | {
      /** Two or more series side by side in each category, each in its own colour with a legend. */
      kind: "groupedBars";
      measure: string;
      categories: string[];
      series: Array<{ name: string; values: number[]; displays: string[] }>;
    };

export interface AgentRunResult {
  intent: Intent;
  reply: string;
  toolCalled: string | null;
  classifier: string;
  toolResult: ToolResult | null;
  hints: ToolHint[];
  /**
   * The customer's saved goal, added at compose time when one is in force. The
   * composer sees it in its own fence and the grounding check counts it as
   * evidence; the tool's result itself never changes.
   */
  goalFacts?: TurnFact[];
}

export interface AgentClassification {
  intent: Intent;
  classifier: string;
  /** Intents the message could mean when the classifier could not tell (roadmap 4). */
  candidates?: Intent[];
}

/** The pill question that asks for each intent, worded as the customer would (customer-questions.ts). */
const CLARIFY_QUESTION: Partial<Record<Intent, string>> = {
  balance: CUSTOMER_QUESTIONS.balance,
  coverage: CUSTOMER_QUESTIONS.coverage,
  products: CUSTOMER_QUESTIONS.products,
  faq: CUSTOMER_QUESTIONS.withdrawals,
  portfolio: CUSTOMER_QUESTIONS.spread,
};

export const CLARIFY_REPLY = "I can help with that in a couple of ways. Which did you mean?";

/**
 * The clarifying question for a message that could mean several things
 * (roadmap 4): one pill per meaning, each a full question that routes with
 * confidence. Null when there are not at least two meanings to offer.
 */
export function clarifyingQuestion(
  candidates: readonly Intent[] | undefined,
): { reply: string; hints: ToolHint[] } | null {
  const hints = (candidates ?? []).flatMap((candidate, index) => {
    const question = CLARIFY_QUESTION[candidate];
    return question ? [questionPill(`hint-clarify-${index}`, question)] : [];
  });
  return hints.length > 1 ? { reply: CLARIFY_REPLY, hints } : null;
}

interface AgentRunOptions {
  toolAuthorityEvaluator?: (intent: Intent, tool: ToolName) => ToolAuthorityDecision;
  /** Today as an ISO date (UTC); fixed in tests so dated answers stay the same. */
  asOf?: string;
  /** The previous turn's intent in this conversation (server-owned history, roadmap 11). */
  previousIntent?: string;
  /** The previous turn's question, so a follow-up keeps the kind of answer it continues. */
  previousMessage?: string;
}

const GBP = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
  minimumFractionDigits: 2,
});

/** One money format everywhere (e.g. £12,500.00), so the reply and its evidence rows always match. */
export function formatGbp(minorUnits: number): string {
  return GBP.format(minorUnits / 100);
}

/** "northfield-bank" -> "Northfield Bank": customers see a name, not a store id. */
const DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** "2025-12-01" -> "1 December 2025". */
export function formatIsoDate(isoDate: string): string {
  return DATE.format(new Date(`${isoDate}T00:00:00Z`));
}

/**
 * The uncovered total with the banking group(s) that hold it. Models copied a
 * bare "Uncovered: £30,000.00" as their opening line and named no bank, so the
 * place is part of the fact: "£30,000.00, all at Northfield Bank".
 */
function describeUncovered(
  totalMinorUnits: number,
  groups: Array<{ bankGroup: string; aboveLimitMinorUnits: number }>,
): string {
  const over = groups.filter((group) => group.aboveLimitMinorUnits > 0);
  if (over.length === 0) return formatGbp(totalMinorUnits);
  if (over.length === 1)
    return `${formatGbp(totalMinorUnits)}, all at ${bankName(over[0]!.bankGroup)}`;
  const parts = over.map((g) => `${formatGbp(g.aboveLimitMinorUnits)} at ${bankName(g.bankGroup)}`);
  return `${formatGbp(totalMinorUnits)}: ${parts.join(" and ")}`;
}

/** The other holders' share is only "protected" when the tool has said they are within their own limit. */
function otherShareFate(otherHoldersWithinLimit: boolean): string {
  return otherHoldersWithinLimit
    ? "is protected under the other holder's own limit"
    : "counts toward the other holder's own limit";
}

/** Words that ask about the limit's history: before, previous, old, used to, was, changed. */
const PAST_QUESTION = /\b(before|previous(ly)?|old(er)?|used to|was|were|chang(e|ed|es))\b/i;

export function asksAboutThePast(message: string): boolean {
  return PAST_QUESTION.test(message);
}

export function bankName(bankGroup: string): string {
  return bankGroup
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function deniedToolExecutionResult(
  intent: Intent,
  classifier: string,
  tool: ToolName,
  reason: string,
): AgentRunResult {
  return {
    intent,
    reply: cannotHelpReply(),
    toolCalled: null,
    classifier,
    toolResult: {
      title: "Policy decision",
      rows: [
        { label: "Decision", value: "Denied" },
        { label: "Reason", value: reason },
        { label: "Requested tool", value: tool },
      ],
    },
    hints: defaultHints("unknown"),
  };
}

function evaluateToolAuthorityOrDeny(
  intent: Intent,
  classifier: string,
  tool: ToolName,
  toolAuthorityEvaluator: (intent: Intent, tool: ToolName) => ToolAuthorityDecision,
): AgentRunResult | null {
  const decision = toolAuthorityEvaluator(intent, tool);
  return decision.allowed
    ? null
    : deniedToolExecutionResult(intent, classifier, tool, decision.reason);
}

function defaultHints(intent: Intent): ToolHint[] {
  const q = CUSTOMER_QUESTIONS;
  switch (intent) {
    case "about":
      return [
        questionPill("hint-balance", q.balance),
        questionPill("hint-coverage", q.coverage),
        questionPill("hint-products", q.products),
      ];
    case "balance":
      // After the customer's own accounts, the comparison puts them next to products banks list on the platform.
      return [
        questionPill("hint-coverage", q.coverage),
        questionPill("hint-compare-holdings", q.compareHoldings),
        // Two charts of the same accounts; the customer picks which to see.
        questionPill("hint-interest-history", q.interestHistory),
        questionPill("hint-access-timeline", q.accessTimeline),
      ];
    case "coverage":
      return [
        questionPill("hint-balance", q.balance),
        // Asks for the spread; consent is then given on the consent card, never by the pill.
        questionPill("hint-optimise", q.spread),
      ];
    case "products":
      return [
        questionPill("hint-compare", q.compareProducts),
        questionPill("hint-faq", q.withdrawals),
      ];
    case "faq":
      return [questionPill("hint-balance", q.balance), questionPill("hint-products", q.products)];
    case "portfolio":
      // No "give consent" pill: consent is only ever given on the consent card.
      return [questionPill("hint-coverage", q.spreadProtected)];
    case "simulation":
      /**
       * No "ask a reviewer" pill: this reply has already created the approval
       * checkpoint, so that pill would read as a second request (the same
       * reason APPROVAL_CHECKPOINT_HINTS has none).
       */
      return [questionPill("hint-balance", q.balance), questionPill("hint-coverage", q.coverage)];
    default:
      return [questionPill("hint-balance", q.balance), questionPill("hint-coverage", q.coverage)];
  }
}

type ProductKind = "instant" | "notice" | "fixed" | "isa";

/**
 * The kinds of product a question names: "show me only easy access
 * products", "what notice accounts do you offer?", "what fixed rate products
 * are available?". Before, every products question got all four, so "only
 * easy access" also listed the fixed and notice savers (routing eval,
 * 2026-11-06). None named: the whole list.
 */
export function namedProductKinds(message: string): ProductKind[] {
  const text = message.toLowerCase();
  const kinds: ProductKind[] = [];
  if (/\b(?:easy[- ]access|instant(?:[- ]access)?)\b/.test(text)) kinds.push("instant");
  if (/\bnotice\b/.test(text)) kinds.push("notice");
  if (/\bfix(?:ed)?\b|\bbonds?\b/.test(text)) kinds.push("fixed");
  if (/\bisas?\b/.test(text)) kinds.push("isa");
  return kinds;
}

function isKind(product: { access: string; isa: boolean }, kind: ProductKind): boolean {
  return kind === "isa" ? product.isa : product.access === kind;
}

type HeldAccount = Awaited<ReturnType<typeof getAccountDetails.execute>>[number];

const KIND_WORDS: Record<ProductKind, string> = {
  instant: "easy-access account",
  notice: "notice account",
  fixed: "fixed term",
  isa: "ISA",
};

/**
 * The held accounts a question names, by bank, by kind or both: "my
 * Northfield Bank fixed term" is one account, "Northfield Bank and
 * Harborview Savings fixed terms" is every fixed term at either. Names
 * nothing: null, so the reply stays the summary of all of them. Also the
 * banks named that hold none of the kinds named, so the reply can say so
 * rather than leave it out.
 */
export function namedHeldAccounts(
  message: string,
  accounts: HeldAccount[],
): { named: HeldAccount[]; missing: string[] } | null {
  const text = message.toLowerCase();
  const bankWord = (a: HeldAccount) => bankName(a.bankGroup).split(" ")[0]!.toLowerCase();
  const banks = [...new Set(accounts.map(bankWord))].filter((word) =>
    new RegExp(`\\b${word}\\b`).test(text),
  );
  const kinds = namedProductKinds(message);
  if (banks.length === 0 && kinds.length === 0) return null;
  const fits = (a: HeldAccount) =>
    (banks.length === 0 || banks.includes(bankWord(a))) &&
    (kinds.length === 0 || kinds.some((kind) => isKind(a, kind)));
  const named = accounts.filter(fits);
  const missing =
    kinds.length === 0
      ? []
      : banks
          .filter((word) => !named.some((a) => bankWord(a) === word))
          .map((word) => bankName(accounts.find((a) => bankWord(a) === word)!.bankGroup));
  return named.length === 0 ? null : { named, missing };
}

/** How money gets out of an account: "fixed until 15 March 2027", "90 days' notice", "instant access". */
function accessOf(account: HeldAccount): string {
  if (account.maturesOn !== null)
    return `fixed until it matures on ${formatIsoDate(account.maturesOn)}`;
  if (account.noticeDays !== null) return `${account.noticeDays} days' notice to withdraw`;
  return "instant access";
}

/** How money gets in and out of a listed product: "instant access", "90 days' notice", "fixed for 12 months". */
function accessTerms(p: { access: string; noticeDays: number | null; termMonths: number | null }) {
  if (p.access === "fixed" && p.termMonths !== null) return `fixed for ${p.termMonths} months`;
  if (p.access === "notice" && p.noticeDays !== null) return `${p.noticeDays} days' notice`;
  return "instant access";
}

/** Words that ask for a comparison, and words that point it at the customer's own savings. */
const COMPARE_WORDS = /\b(compare|comparison|compared|versus|vs\.?|stack up)\b/i;
const OWN_SAVINGS_WORDS = /\b(my|mine|i hold|i have|i've got)\b/i;

/**
 * A products question asks for a comparison when it says so; it is about the
 * customer's own savings when it says "my" (the pill after a balance answer
 * does). Read from the words, not guessed: the server keeps no conversation
 * history yet (roadmap item 11), so "how do they compare" after a balance
 * answer is read as the platform comparison until it does.
 */
export function comparisonBasis(message: string): "leading" | "holdings" | null {
  // "What rate am I getting on my fixed term?": only the holdings comparison shows an account's own rate.
  if (OWN_RATE_QUESTION.test(message)) return "holdings";
  if (!COMPARE_WORDS.test(message)) return null;
  return OWN_SAVINGS_WORDS.test(message) ? "holdings" : "leading";
}

const TYPE_LABEL: Record<string, string> = {
  easy_access: "Easy access",
  notice: "Notice",
  fixed_term: "Fixed term",
  cash_isa: "Cash ISA",
};

const NOT_ADVICE = "These are facts about each product, not a recommendation.";

/** ", 12 months" for a fixed term; nothing for products without one. */
function term(months: number | null): string {
  return months === null ? "" : `, ${months} months`;
}

type HeldComparison = Awaited<ReturnType<typeof compareProducts.execute>>["holdings"][number];

const yoursLabel = (held: HeldComparison) =>
  `${bankName(held.bankGroup)} · ${held.productName}${held.ownership === "joint" ? " (joint)" : ""}`;

/**
 * The customer's accounts next to the products partner banks list on the
 * platform (the banks, not the platform, set their rates and limits; owner
 * correction 2026-11-06), side by side per
 * type, and a look back over six whole months: what the accounts earned next
 * to what the same money would have earned in the best listed product of the
 * same type, moving only when a real move was possible (the savings engine).
 * Past facts only, never a suggestion to move; every figure is also a row,
 * so the grounding check and screen readers see it.
 */
function holdingsComparisonResult(
  intent: Intent,
  classifier: string,
  holdings: HeldComparison[],
  hints: ToolHint[],
): AgentRunResult {
  const looked = holdings.filter((held) => held.hindsight !== null);
  const months = looked[0]?.hindsight?.months.map((m) => m.month) ?? [];
  const sumAt = (index: number, key: "actualMinor" | "alternativeMinor") =>
    looked.reduce((sum, held) => sum + (held.hindsight?.months[index]?.[key] ?? 0), 0);
  const actual = months.map((_, i) => sumAt(i, "actualMinor"));
  const alternative = months.map((_, i) => sumAt(i, "alternativeMinor"));
  const actualTotal = actual.reduce((a, b) => a + b, 0);
  const alternativeTotal = alternative.reduce((a, b) => a + b, 0);
  const first = months[0] ? MONTH_LONG.format(monthDate(months[0])) : "";
  const last = months.at(-1) ? MONTH_LONG.format(monthDate(months.at(-1)!)) : "";
  const period = `${first} to ${last}`;
  /** Neutral words: a past fact about the same money, never a suggestion to switch (item 12's advice line). */
  const SAME_MONEY = "Same money in the best listed product";

  const whenMoved = (held: HeldComparison) => {
    const h = held.hindsight;
    if (!h || h.betterFrom === null) return "no listed product paid more";
    if (h.movedOn === null) return "the account's terms allowed no change in time";
    return `in the listed product from ${formatIsoDate(h.movedOn)}`;
  };

  const lookBack =
    months.length === 0
      ? ""
      : ` Over ${period} your accounts earned ${formatGbp(actualTotal)}; the same money in the best product of the same type a partner bank lists that would take it, from the earliest date each account's terms allowed (instant access at once, a notice account after its notice, a fixed term at maturity), would have earned ${formatGbp(alternativeTotal)}.`;

  return {
    intent,
    reply: `Here is each of your accounts next to the products of the same type that partner banks list on the platform; each bank sets its own rate and deposit limits.${lookBack} ${NOT_ADVICE}`,
    toolCalled: "compareProducts",
    classifier,
    toolResult: {
      evidence: evidenceFor("compareProducts"),
      title: "Your savings and products banks list on the platform",
      rows: [
        ...holdings.flatMap((held) => [
          {
            label: `Yours: ${yoursLabel(held)} (${TYPE_LABEL[held.type]})`,
            value: `${held.annualRatePercent}%`,
          },
          ...held.listedProducts.map((product) => ({
            label: `Listed: ${bankName(product.bankGroup)} · ${product.name}${term(product.termMonths)}`,
            value: `${product.annualRatePercent}%`,
          })),
          ...(held.hindsight
            ? [
                {
                  label: `${yoursLabel(held)}: earned, ${period}`,
                  value: formatGbp(held.hindsight.actualTotalMinor),
                },
                {
                  label: `${yoursLabel(held)}: ${SAME_MONEY.toLowerCase()}`,
                  value: `${formatGbp(held.hindsight.alternativeTotalMinor)} (${whenMoved(held)})`,
                },
              ]
            : []),
        ]),
        ...(months.length > 0
          ? [
              { label: `All accounts earned, ${period}`, value: formatGbp(actualTotal) },
              {
                label: `All accounts, ${SAME_MONEY.toLowerCase()}`,
                value: formatGbp(alternativeTotal),
              },
            ]
          : []),
      ],
      table: {
        columns: ["Your account", "Listed by a bank, same type"],
        rows: holdings.map((held) => {
          const best = held.listedProducts[0];
          const h = held.hindsight;
          return {
            label: TYPE_LABEL[held.type] ?? held.type,
            cells: [
              `${yoursLabel(held)}: ${held.annualRatePercent}%${h ? `, earned ${formatGbp(h.actualTotalMinor)}` : ""}`,
              best
                ? `${bankName(best.bankGroup)} · ${best.name}${term(best.termMonths)}: ${best.annualRatePercent}%${h ? `, ${formatGbp(h.alternativeTotalMinor)} (${whenMoved(held)})` : ""}`
                : "No listed product of this type would take this balance",
            ],
          };
        }),
      },
      ...(months.length > 0
        ? {
            chart: {
              kind: "groupedBars" as const,
              measure: `Interest each month, ${period}`,
              categories: months.map((m) => MONTH_SHORT.format(monthDate(m))),
              series: [
                { name: "Your accounts", values: actual, displays: actual.map(formatGbp) },
                { name: SAME_MONEY, values: alternative, displays: alternative.map(formatGbp) },
              ],
            },
          }
        : {}),
    },
    hints,
  };
}

async function compareProductsReply(
  intent: Intent,
  classifier: string,
  basis: "leading" | "holdings",
  ctx: ToolContext,
  toolAuthorityEvaluator: (intent: Intent, tool: ToolName) => ToolAuthorityDecision,
  asOf: string,
): Promise<AgentRunResult> {
  const denied = evaluateToolAuthorityOrDeny(
    intent,
    classifier,
    "compareProducts",
    toolAuthorityEvaluator,
  );
  if (denied) return denied;
  const comparison = await compareProducts.execute({ basis, asOf }, ctx);
  const hints = [
    questionPill("hint-faq", CUSTOMER_QUESTIONS.withdrawals),
    questionPill("hint-coverage", CUSTOMER_QUESTIONS.coverage),
  ];

  if (basis === "holdings" && comparison.holdings.length > 0) {
    return holdingsComparisonResult(intent, classifier, comparison.holdings, hints);
  }

  const noHoldings =
    basis === "holdings"
      ? "You don't hold any accounts yet, so here are the products banks list on the platform. "
      : "";
  return {
    intent,
    reply: `${noHoldings}Here is the highest rate in each type of savings product listed on the platform, as each bank pays today. ${NOT_ADVICE}`,
    toolCalled: "compareProducts",
    classifier,
    toolResult: {
      evidence: evidenceFor("compareProducts"),
      title: "Highest rate in each type",
      rows: comparison.leading.map((product) => ({
        label: TYPE_LABEL[product.type] ?? product.type,
        value: `${bankName(product.bankGroup)} · ${product.name}: ${product.annualRatePercent}%${term(product.termMonths)}`,
      })),
    },
    hints,
  };
}

/** Words that ask for one of the two charts of the customer's own accounts. */
const INTEREST_WORDS = /\binterest\b/i;
const PAID_WORDS = /\b(paid|earned|each month|per month|monthly|last|history|so far)\b/i;
const ACCESS_WORDS =
  /\b(get to|get at|access|available|withdraw|take out|matures?|maturing|maturity|unlock)\b/i;

/**
 * A balance question asks for a chart when it says so: interest paid over
 * past months, or when the money can be reached. Neither projects interest:
 * a projection on the customer's own balance waits for item 12's advice line.
 */
export function chartKindOf(message: string): "interestHistory" | "accessTimeline" | null {
  if (INTEREST_WORDS.test(message) && PAID_WORDS.test(message)) return "interestHistory";
  return ACCESS_WORDS.test(message) ? "accessTimeline" : null;
}

const MONTH_LONG = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const MONTH_SHORT = new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" });
const DAY_SHORT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const monthDate = (month: string) => new Date(`${month}-01T00:00:00Z`);

/** Today in UTC as an ISO date, the same calendar the tools count days in. */
function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function accountLabel(account: { bankGroup: string; productName: string; ownership: string }) {
  return `${bankName(account.bankGroup)} · ${account.productName}${account.ownership === "joint" ? " (joint)" : ""}`;
}

function noAccountsResult(
  intent: Intent,
  classifier: string,
  tool: EunomiaToolName,
): AgentRunResult {
  return {
    intent,
    reply: "I can't find any accounts for you.",
    toolCalled: tool,
    classifier,
    toolResult: {
      evidence: evidenceFor(tool),
      title: "Account summary",
      rows: [{ label: "Status", value: "No accounts found for this customer scope" }],
    },
    hints: defaultHints("balance"),
  };
}

async function interestHistoryReply(
  intent: Intent,
  classifier: string,
  ctx: ToolContext,
  asOf: string,
): Promise<AgentRunResult> {
  const history = await getInterestHistory.execute({ asOf, months: 6 }, ctx);
  if (history.accounts.length === 0)
    return noAccountsResult(intent, classifier, "getInterestHistory");
  const first = MONTH_LONG.format(monthDate(history.months[0]!.month));
  const last = MONTH_LONG.format(monthDate(history.months.at(-1)!.month));
  const total = formatGbp(history.totalMinorUnits);
  return {
    intent,
    reply: `Your accounts were paid ${total} in interest over the last ${history.months.length} whole months, ${first} to ${last}. Each month is shown below.`,
    toolCalled: "getInterestHistory",
    classifier,
    toolResult: {
      evidence: evidenceFor("getInterestHistory"),
      title: "Interest paid each month",
      rows: [
        ...history.months.map((m) => ({
          label: MONTH_LONG.format(monthDate(m.month)),
          value: formatGbp(m.totalMinorUnits),
        })),
        { label: `Total, ${first} to ${last}`, value: total },
      ],
      chart: {
        kind: "bars",
        measure: "Interest paid in each month",
        bars: history.months.map((m) => ({
          label: MONTH_SHORT.format(monthDate(m.month)),
          value: m.totalMinorUnits,
          display: formatGbp(m.totalMinorUnits),
        })),
      },
    },
    hints: [
      questionPill("hint-access-timeline", CUSTOMER_QUESTIONS.accessTimeline),
      questionPill("hint-balance", CUSTOMER_QUESTIONS.balance),
    ],
  };
}

async function accessTimelineReply(
  intent: Intent,
  classifier: string,
  ctx: ToolContext,
  asOf: string,
): Promise<AgentRunResult> {
  const timeline = await getAccessTimeline.execute({ asOf }, ctx);
  if (timeline.length === 0) return noAccountsResult(intent, classifier, "getAccessTimeline");
  const total = timeline.reduce((sum, a) => sum + a.balance.minorUnits, 0);
  const now = timeline
    .filter((a) => a.availableOn === asOf)
    .reduce((sum, a) => sum + a.balance.minorUnits, 0);
  let opening = `${formatGbp(now)} of your ${formatGbp(total)} can be withdrawn today; the rest becomes available on the dates below.`;
  if (now === total) opening = `All ${formatGbp(total)} of your savings can be withdrawn today.`;
  if (now === 0)
    opening = `None of your ${formatGbp(total)} can be withdrawn today; each account's date is below.`;
  const hasNotice = timeline.some((a) => a.noticeDays !== null);

  /** One bar per date, so two accounts that open up on the same day stack into one figure. */
  const byDate = new Map<string, number>();
  for (const account of timeline) {
    byDate.set(
      account.availableOn,
      (byDate.get(account.availableOn) ?? 0) + account.balance.minorUnits,
    );
  }
  const when = (account: (typeof timeline)[number]) => {
    if (account.availableOn === asOf) return "now";
    if (account.noticeDays !== null)
      return `${formatIsoDate(account.availableOn)}, after ${account.noticeDays} days' notice`;
    return `${formatIsoDate(account.availableOn)}, at maturity`;
  };
  return {
    intent,
    reply: `${opening}${hasNotice ? " A notice account's date counts its notice from today." : ""}`,
    toolCalled: "getAccessTimeline",
    classifier,
    toolResult: {
      evidence: evidenceFor("getAccessTimeline"),
      title: "When your money is available",
      rows: [
        ...timeline.map((account) => ({
          label: accountLabel(account),
          value: `${formatGbp(account.balance.minorUnits)}: ${when(account)}`,
        })),
        { label: "Available today", value: formatGbp(now) },
        { label: "Total across all accounts", value: formatGbp(total) },
      ],
      chart: {
        kind: "bars",
        measure: "Money that becomes available on each date",
        bars: [...byDate.entries()].map(([date, minorUnits]) => ({
          label: date === asOf ? "Today" : DAY_SHORT.format(new Date(`${date}T00:00:00Z`)),
          value: minorUnits,
          display: formatGbp(minorUnits),
        })),
      },
    },
    hints: [
      questionPill("hint-interest-history", CUSTOMER_QUESTIONS.interestHistory),
      questionPill("hint-faq", CUSTOMER_QUESTIONS.withdrawals),
    ],
  };
}

/** A question that expects a yes or a no: it opens with a verb ("Am I…", "Is my…", "Will…"). */
const YES_NO_QUESTION = /^\s*(am|is|are|was|were|will|would|do|does|did|can|could|have|has)\b/i;

export async function runAgent(
  message: string,
  ctx: ToolContext,
  classification?: AgentClassification,
  options: AgentRunOptions = {},
): Promise<AgentRunResult> {
  const { intent, classifier, candidates } = classification ?? (await classifyIntent(message, ctx));
  const policyDecision = evaluateIntentPolicy(intent);
  const toolAuthorityEvaluator = options.toolAuthorityEvaluator ?? evaluateToolAuthority;

  if (policyDecision.allowed === false) {
    return {
      intent,
      reply: cannotHelpReply(),
      toolCalled: null,
      classifier,
      toolResult: {
        title: "Policy decision",
        rows: [
          { label: "Decision", value: "Denied" },
          { label: "Reason", value: policyDecision.reason },
          { label: "Risk tier", value: policyDecision.riskTier },
        ],
      },
      hints: defaultHints("unknown"),
    };
  }

  switch (intent) {
    case "about": {
      // No tool and no customer data: the answer comes from the assistant profile.
      const profile = assistantProfileFromEnv();
      return {
        intent,
        reply: aboutReply(profile),
        toolCalled: null,
        classifier,
        toolResult: {
          title: `About ${profile.name}`,
          rows: [
            {
              label: "Assistant",
              value: identityLine(profile),
            },
            ...profile.canDo.map((item) => ({ label: "Can", value: item })),
            ...profile.wontDo.map((item) => ({ label: "Won't", value: item })),
            { label: "Talk to a person", value: profile.handoff },
          ],
        },
        hints: defaultHints(intent),
      };
    }
    case "balance": {
      const chart = chartKindOf(message);
      if (chart) {
        const tool = chart === "interestHistory" ? "getInterestHistory" : "getAccessTimeline";
        const denied = evaluateToolAuthorityOrDeny(
          intent,
          classifier,
          tool,
          toolAuthorityEvaluator,
        );
        if (denied) return denied;
        const asOf = options.asOf ?? todayIso();
        return chart === "interestHistory"
          ? interestHistoryReply(intent, classifier, ctx, asOf)
          : accessTimelineReply(intent, classifier, ctx, asOf);
      }
      const toolAuthorityDenied = evaluateToolAuthorityOrDeny(
        intent,
        classifier,
        "getAccountDetails",
        toolAuthorityEvaluator,
      );
      if (toolAuthorityDenied) {
        return toolAuthorityDenied;
      }

      const accounts = await getAccountDetails.execute({}, ctx);
      if (accounts.length === 0) {
        return {
          intent,
          reply: "I can't find any accounts for you.",
          toolCalled: "getAccountDetails",
          classifier,
          toolResult: {
            evidence: evidenceFor("getAccountDetails"),
            title: "Account summary",
            rows: [{ label: "Status", value: "No accounts found for this customer scope" }],
          },
          hints: defaultHints(intent),
        };
      }

      /**
       * A question naming one of the customer's accounts ("tell me everything
       * about my Northfield Bank fixed term") is answered about that account:
       * its balance, its own rate and how money gets out, in one reply. The
       * rows keep the "<bank> · <product>" label the grounding check reads.
       */
      const asked = namedHeldAccounts(message, accounts);
      if (asked) {
        const sentences = asked.named.map(
          (a) =>
            `Your ${accountLabel(a)} holds ${formatGbp(a.balance.minorUnits)} at ${a.annualRatePercent}%, ${accessOf(a)}.`,
        );
        const kinds = namedProductKinds(message).map((kind) => KIND_WORDS[kind]);
        const notHeld = asked.missing.map(
          (bank) => `You hold no ${kinds.join(" or ")} at ${bank}.`,
        );
        return {
          intent,
          reply: [...sentences, ...notHeld].join(" "),
          toolCalled: "getAccountDetails",
          classifier,
          toolResult: {
            evidence: evidenceFor("getAccountDetails"),
            title: asked.named.length === 1 ? "Account details" : "Account summary",
            rows: asked.named.flatMap((a) => [
              { label: accountLabel(a), value: formatGbp(a.balance.minorUnits) },
              { label: `${accountLabel(a)}: rate`, value: `${a.annualRatePercent}%` },
              { label: `${accountLabel(a)}: access`, value: accessOf(a) },
            ]),
          },
          hints: defaultHints(intent),
        };
      }

      // Answer first with the total; the per-account breakdown lives in the
      // Account summary rows, so the reply does not repeat it line by line.
      const total = accounts.reduce((sum, a) => sum + a.balance.minorUnits, 0);
      const accountWord = accounts.length === 1 ? "savings account" : "savings accounts";
      return {
        intent,
        reply: `You have ${formatGbp(total)} across ${accounts.length} ${accountWord}. Here's how it's split:`,
        toolCalled: "getAccountDetails",
        classifier,
        toolResult: {
          evidence: evidenceFor("getAccountDetails"),
          title: "Account summary",
          rows: [
            ...accounts.map((a) => ({
              label: `${bankName(a.bankGroup)} · ${a.productName}${a.ownership === "joint" ? " (joint)" : ""}`,
              value: formatGbp(a.balance.minorUnits),
            })),
            /**
             * The total the reply opens with is evidence too: without this row
             * the reply stated a figure the evidence did not hold, and a model
             * (told never to add figures up) could not quote it; one did add
             * them up, wrongly (roadmap item 1).
             */
            { label: "Total across all accounts", value: formatGbp(total) },
          ],
        },
        hints: defaultHints(intent),
      };
    }

    case "coverage": {
      const toolAuthorityDenied = evaluateToolAuthorityOrDeny(
        intent,
        classifier,
        "getFscsCoverage",
        toolAuthorityEvaluator,
      );
      if (toolAuthorityDenied) {
        return toolAuthorityDenied;
      }

      const coverage = await getFscsCoverage.execute({}, ctx);
      const limit = formatGbp(coverage.limit.minorUnits);
      const since = formatIsoDate(coverage.limitEffectiveFrom);
      const limitRows = [
        { label: "FSCS limit", value: `${limit} per person, per bank, since ${since}` },
        {
          label: "Joint accounts",
          value: `Each holder is protected up to ${formatGbp(coverage.jointAccounts.limitPerHolder.minorUnits)} on their own share`,
        },
        // Only for a question about the past (see the rows below).
        ...(asksAboutThePast(message)
          ? [
              {
                label: `Previous limit (before ${since})`,
                value: formatGbp(coverage.previousLimit.minorUnits),
              },
            ]
          : []),
      ];
      /**
       * "What's the FSCS limit?" asks for the scheme's figure, not this
       * customer's cover: the limit and its date from the protection rule,
       * and none of their own figures (the customer who asked "no, I meant
       * the limit set by the government" had just been shown their cover).
       */
      const lower = message.toLowerCase();
      if (LIMIT_ASKED.test(lower) && !PERSONAL_CUE.test(lower)) {
        return {
          intent,
          reply: `The FSCS protects eligible deposits up to ${limit} per person, per bank, since ${since}. A joint account counts toward each holder's own limit on their share.`,
          toolCalled: "getFscsCoverage",
          classifier,
          toolResult: {
            evidence: evidenceFor("getFscsCoverage", [
              `Protection rule ${coverage.schemeVersion}.`,
            ]),
            title: "FSCS protection limit",
            rows: limitRows,
          },
          hints: defaultHints(intent),
        };
      }
      const joint = coverage.jointAccounts.accounts;
      const overLimit = coverage.byBankGroup.filter((group) => group.aboveLimitMinorUnits > 0);
      /**
       * "All of it is protected" is only true if the other holders of a joint
       * account are also within their own limit; the tool says so as a yes/no.
       */
      const allProtected =
        overLimit.length === 0 && joint.every((account) => account.otherHoldersWithinLimit);
      // "Am I covered?" is answered "Yes."; "What should I do if my bank fails?" is not a yes/no question.
      const yes = YES_NO_QUESTION.test(message) ? "Yes. " : "";
      const answer =
        overLimit.length > 0
          ? `Not all of it. ${overLimit
              .map((g) => `${formatGbp(g.aboveLimitMinorUnits)} at ${bankName(g.bankGroup)}`)
              .join(
                " and ",
              )} is above the FSCS limit of ${limit} per person, per bank, so it is not protected. You could move it to a different bank to protect it.`
          : allProtected
            ? `${yes}All ${formatGbp(coverage.totalHeld.minorUnits)} you hold is protected by the FSCS.`
            : `${yes}Your share of your savings is within the FSCS limit of ${limit} per person, per bank.`;
      /**
       * Joint balances count half (or a third, ...) toward each holder's limit,
       * so the reply says how, or the customer sees two totals that disagree.
       */
      const jointSentences = joint.map(
        (account) =>
          `Your ${bankName(account.bankGroup)} · ${account.productName} is a joint account: ${formatGbp(account.yourShareMinorUnits)} of its ${formatGbp(account.balanceMinorUnits)} is your share, and the other ${formatGbp(account.otherHoldersShareMinorUnits)} ${otherShareFate(account.otherHoldersWithinLimit)}.`,
      );

      return {
        intent,
        reply: [answer, ...jointSentences].join(" "),
        toolCalled: "getFscsCoverage",
        classifier,
        toolResult: {
          evidence: evidenceFor("getFscsCoverage", [`Protection rule ${coverage.schemeVersion}.`]),
          title: "Protection summary",
          rows: [
            { label: "Total you hold", value: formatGbp(coverage.totalHeld.minorUnits) },
            {
              label: "FSCS limit",
              value: `${limit} per person, per bank, since ${formatIsoDate(coverage.limitEffectiveFrom)}`,
            },
            {
              label: "Not protected",
              value: describeUncovered(coverage.uncovered.minorUnits, coverage.byBankGroup),
            },
            {
              label: "Joint accounts",
              value: `Each holder is protected up to ${formatGbp(coverage.jointAccounts.limitPerHolder.minorUnits)} on their own share`,
            },
            ...joint.map((account) => ({
              // "Joint" in the label: without it models read the share as the whole balance.
              label: `Joint account: ${bankName(account.bankGroup)} · ${account.productName}`,
              value: `${formatGbp(account.balanceMinorUnits)} in total; your share is ${formatGbp(account.yourShareMinorUnits)}; the other ${formatGbp(account.otherHoldersShareMinorUnits)} ${otherShareFate(account.otherHoldersWithinLimit)}`,
            })),
            ...coverage.byBankGroup.map((group) => ({
              label: `At ${bankName(group.bankGroup)}`,
              value:
                group.aboveLimitMinorUnits > 0
                  ? `${formatGbp(group.heldMinorUnits)} held, ${formatGbp(group.aboveLimitMinorUnits)} above your limit and not protected`
                  : `${formatGbp(group.heldMinorUnits)} held, none above your limit`,
            })),
            /**
             * Only for a question about the past: given the old limit on a
             * present-tense question, models volunteered it despite the
             * prompt rule (2026-11-03 gate). Not shown means not said.
             */
            ...(asksAboutThePast(message)
              ? [
                  {
                    label: `Previous limit (before ${formatIsoDate(coverage.limitEffectiveFrom)})`,
                    value: formatGbp(coverage.previousLimit.minorUnits),
                  },
                ]
              : []),
          ],
        },
        hints: defaultHints(intent),
      };
    }

    case "products": {
      /**
       * "How do they compare?" straight after the customer's own balances
       * means their accounts against the platform's (the owner's ask for
       * 17a), now that the server knows the previous turn (roadmap 11).
       */
      /**
       * A follow-up keeps the kind of answer it continues: "sorry, I meant
       * Harborview" after "what rate am I getting on my Northfield account?"
       * is still the customer's own rates, not the product list (roadmap 11c,
       * the conversation eval, 2026-11-06).
       */
      const asked =
        comparisonBasis(message) ??
        (options.previousMessage && isFollowUp(message)
          ? comparisonBasis(options.previousMessage)
          : null);
      const basis =
        asked === "leading" && options.previousIntent === "balance" ? "holdings" : asked;
      if (basis !== null)
        return compareProductsReply(
          intent,
          classifier,
          basis,
          ctx,
          toolAuthorityEvaluator,
          options.asOf ?? todayIso(),
        );
      const toolAuthorityDenied = evaluateToolAuthorityOrDeny(
        intent,
        classifier,
        "getAvailableProducts",
        toolAuthorityEvaluator,
      );
      if (toolAuthorityDenied) {
        return toolAuthorityDenied;
      }

      // Only what a bank will take new money into: a closed product stays with its holders.
      const catalogue = (await getAvailableProducts.execute({}, ctx)).filter(
        (p) => p.openToNewMoney,
      );
      const named = namedProductKinds(message);
      const matching = catalogue.filter((p) => named.some((kind) => isKind(p, kind)));
      // A type the platform does not offer gets the whole list, never an empty one.
      const products = matching.length > 0 ? matching : catalogue;
      /**
       * Each product with the bank that lists it and that bank's terms: the
       * platform sets none of them (owner correction 2026-11-06).
       */
      const terms = (p: (typeof products)[number]) =>
        `${p.annualRatePercent}% (${accessTerms(p)}, ${formatGbp(p.minDepositMinorUnits)} to ${formatGbp(p.maxDepositMinorUnits)})`;
      const lines = products.map((p) => `${bankName(p.bankGroup)} · ${p.name}: ${terms(p)}`);
      return {
        intent,
        reply: `Here's what partner banks list on the platform; each bank sets its own rate and deposit limits:\n${lines.join("\n")}`,
        toolCalled: "getAvailableProducts",
        classifier,
        toolResult: {
          evidence: evidenceFor("getAvailableProducts"),
          title: "Products banks list on the platform",
          rows: products.map((p) => ({
            label: `${bankName(p.bankGroup)} · ${p.name}`,
            value: terms(p),
          })),
        },
        hints: defaultHints(intent),
      };
    }

    case "faq": {
      const toolAuthorityDenied = evaluateToolAuthorityOrDeny(
        intent,
        classifier,
        "searchFaq",
        toolAuthorityEvaluator,
      );
      if (toolAuthorityDenied) {
        return toolAuthorityDenied;
      }

      const results = await searchFaq.execute({ query: message, limit: 2 }, ctx);
      if (results.length === 0) {
        return {
          intent,
          reply:
            "I couldn't find anything in the FAQ for that — let me connect you with a specialist.",
          toolCalled: "searchFaq",
          classifier,
          toolResult: {
            evidence: evidenceFor("searchFaq"),
            title: "FAQ search",
            rows: [{ label: "Status", value: "No matching FAQ entries" }],
          },
          hints: defaultHints(intent),
        };
      }

      // The passages themselves; the card pairs each with the question it answers.
      const answer = results.map((r) => r.excerpt).join("\n\n");
      return {
        intent,
        reply: answer,
        toolCalled: "searchFaq",
        classifier,
        toolResult: {
          evidence: evidenceFor("searchFaq"),
          title: "FAQ matches",
          rows: results.map((r) => ({ label: r.title, value: r.excerpt })),
        },
        hints: defaultHints(intent),
      };
    }

    case "simulation": {
      return {
        intent,
        reply:
          "Running a projection simulation is a sensitive action. I created an approval checkpoint. Ask a reviewer to approve it through /v1/approvals/{approvalId}/decision.",
        toolCalled: null,
        classifier,
        toolResult: {
          title: "Simulation gate",
          rows: [{ label: "Status", value: "Reviewer approval required before execution" }],
        },
        hints: defaultHints(intent),
      };
    }

    case "portfolio": {
      /**
       * A personal spread is never computed from chat text. The turn pipeline
       * asks for consent on a checkbox card and a reviewer approves before the
       * spread is computed (approval/executors.ts). Reaching this branch means
       * those steps were skipped, so it answers without any figures.
       */
      return {
        intent,
        reply:
          "I can sketch how your savings could be spread, but only after you give consent on the consent card and a reviewer has checked it.",
        toolCalled: null,
        classifier,
        toolResult: null,
        hints: defaultHints(intent),
      };
    }

    default: {
      /**
       * The classifier could tell it was one of a few things but not which
       * (roadmap 4): ask, with one pill per meaning, rather than guess. A
       * pill is a full question, so the answer routes with confidence.
       */
      const clarify = clarifyingQuestion(candidates);
      if (clarify) {
        return { intent, toolCalled: null, classifier, toolResult: null, ...clarify };
      }
      return {
        intent,
        reply: cannotHelpReply(),
        toolCalled: null,
        classifier,
        toolResult: null,
        hints: defaultHints(intent),
      };
    }
  }
}

// re-export for callers that only need comparison, not the whole tool set
export { compareProducts };
