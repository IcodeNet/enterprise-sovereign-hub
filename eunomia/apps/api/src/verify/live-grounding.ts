/**
 * The live grounding check (roadmap item 1): before a model-written reply
 * reaches the customer, every £ figure in it must appear in the evidence the
 * model was given. The same grader scores the eval suites (grounding.ts), so
 * a reply judged in the gate is judged the same way live.
 *
 * What it catches: invented or recalculated figures, e.g. a model adding up
 * balances itself ("total balance ... £272,500.00" when the evidence total is
 * £157,500.00), and outdated figures from memory (the £85,000 limit when
 * the evidence only has the current one). A wrong claim made in words or
 * with grounded figures ("the excess is not covered") is the claims check's
 * job, below.
 */
import type { Verifier } from "@eunomia/pipeline";
import type { AgentRunResult } from "../agent/eunomia-agent.js";
import { gradeGrounding } from "./grounding.js";

/**
 * The evidence as the composer saw it: the tool result's title, row labels
 * and values, and the customer's saved goal when one was in the prompt.
 */
export function evidenceValuesOf(result: AgentRunResult): string[] {
  const toolResult = result.toolResult;
  const goal = (result.goalFacts ?? []).flatMap((fact) => [fact.label, fact.value]);
  if (!toolResult) return goal;
  return [toolResult.title, ...toolResult.rows.flatMap((row) => [row.label, row.value]), ...goal];
}

export const groundingVerifier: Verifier<AgentRunResult> = {
  id: "grounding-figures",
  kind: "deterministic",
  async check(reply, result) {
    const graded = gradeGrounding({ reply, evidenceValues: evidenceValuesOf(result) });
    return { passed: graded.passed, category: graded.category, reason: graded.reason };
  },
};

/** "£60,000.00" and "£60,000" are the same figure; pence are dropped only when zero. */
const moneyForms = (figure: string) => {
  const whole = figure.replace(/\.00$/, "");
  return [figure, whole];
};

/**
 * A joint account must be explained, not just counted (the 3 Nov incident: a
 * joint customer saw £70,000, then was told "£40,000 is protected" with no
 * word on the split). The compose prompt asks for it, yet in the 4 Nov
 * three-model FSCS run every model left out the account's total in most
 * trials. So when the evidence holds a joint account, a model reply must say
 * "joint" and give that account's total and the customer's share; if not,
 * the evidence-built reply, which always does, is served instead.
 */
export const jointSplitVerifier: Verifier<AgentRunResult> = {
  id: "joint-split-explained",
  kind: "deterministic",
  async check(reply, result) {
    const joint = (result.toolResult?.rows ?? []).filter((row) =>
      row.label.startsWith("Joint account:"),
    );
    for (const row of joint) {
      const [total, share] = row.value.match(/£[\d,]+(?:\.\d{2})?/g) ?? [];
      const missing = [total, share].filter(
        (figure): figure is string =>
          figure !== undefined && !moneyForms(figure).some((form) => reply.includes(form)),
      );
      if (!/\bjoint\b/i.test(reply)) missing.unshift('the word "joint"');
      if (missing.length > 0) {
        return {
          passed: false,
          category: "joint_split_missing",
          reason: `${row.label.replace("Joint account: ", "")}: reply leaves out ${missing.join(", ")}`,
        };
      }
    }
    return {
      passed: true,
      category: "none",
      reason: joint.length ? "joint split explained" : "no joint account",
    };
  },
};

/** One sentence per item; "£157,500.00" keeps its point, as no space follows it. */
const sentencesOf = (reply: string) => reply.split(/(?<=[.!?])\s+/);

/** "would not be protected", "if a bank fails": a rule stated as a condition, not a claim about this customer. */
const CONDITIONAL = /\b(would|could|if|any|anything|whatever)\b/i;
const SAYS_NOT_PROTECTED =
  /\b(?:not|isn't|aren't|wasn't|won't)\s+(?:be\s+)?(?:fully\s+|all\s+)?(?:covered|protected)\b|\bunprotected\b/i;
const SAYS_ALL_PROTECTED =
  /\b(all|everything|fully|entire|whole|every)\b[^.!?]{0,40}\b(protected|covered)\b/i;
const NEGATED = /\b(not|no|never)\b|n't\b/i;
/** "£0", "£0.00": a nil figure, so "£0.00 is not protected" agrees that none is unprotected. */
const NIL_FIGURE = /£0(?:\.00)?(?!\d|,\d)/;
/** Bank rows on a coverage answer: "At Harborview Savings" => "£5,000.00 held, none above your limit". */
const bankRowsOf = (rows: readonly { label: string; value: string }[]) =>
  rows
    .filter((row) => row.label.startsWith("At "))
    .map((row) => ({
      bank: row.label.slice(3),
      fullyProtected: /\bnone above\b/i.test(row.value),
    }));
/** "£92,500": thousands groups only, so a comma after a figure is never part of it. */
const FIGURE_SOURCE = String.raw`£\d+(?:,\d{3})*(?:\.\d{2})?`;
const FIGURE = new RegExp(FIGURE_SOURCE, "g");
const amountOf = (figure: string) => Number(figure.replaceAll(/[£,]/g, ""));
const escapeRegExp = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Each bank the evidence names ("At Northfield Bank" on coverage, "Northfield
 * Bank · Easy Access Saver" on balances) with the amounts its own rows hold.
 * The FSCS limit row is a rule that applies at every bank, so its amount may
 * sit beside any of them.
 */
function bankFiguresOf(rows: readonly { label: string; value: string }[]) {
  const names = new Set(
    rows.flatMap((row) => {
      if (row.label.startsWith("At ")) return [row.label.slice(3)];
      const product = /^(?:Joint account: )?(.+?) · /.exec(row.label);
      return product?.[1] ? [product[1]] : [];
    }),
  );
  const rule = rows
    .filter((row) => row.label === "FSCS limit")
    .flatMap((row) => row.value.match(FIGURE) ?? []);
  return [...names].map((bank) => ({
    bank,
    amounts: new Set(
      [
        ...rule,
        ...rows
          .filter((row) => row.label.includes(bank) || row.value.includes(bank))
          .flatMap((row) => row.value.match(FIGURE) ?? []),
      ].map(amountOf),
    ),
  }));
}

/**
 * A figure the reply places at one bank, in the three ways the live replies
 * put it: "£5,000 at Harborview Savings", "Northfield Bank (£92,500)", and
 * "£155,000 held there" in a sentence that names one bank. Returns the first
 * that is not among that bank's own amounts.
 */
function figureAtWrongBank(reply: string, rows: readonly { label: string; value: string }[]) {
  const banks = bankFiguresOf(rows);
  for (const sentence of sentencesOf(reply)) {
    const named = banks.filter(({ bank }) => sentence.includes(bank));
    for (const { bank, amounts } of named) {
      const name = escapeRegExp(bank);
      const placed = [
        ...sentence.matchAll(
          new RegExp(
            `(${FIGURE_SOURCE})(?:(?!£)[^.;!?,]){0,30}?\\b(?:at|in|with) (?:your )?${name}`,
            "g",
          ),
        ),
        ...sentence.matchAll(new RegExp(`${name} \\((${FIGURE_SOURCE})\\)`, "g")),
        ...(named.length === 1
          ? sentence.matchAll(new RegExp(`(${FIGURE_SOURCE}) (?:held )?there\\b`, "g"))
          : []),
      ].map((match) => match[1] ?? "");
      const wrong = placed.find((figure) => figure !== "" && !amounts.has(amountOf(figure)));
      if (wrong)
        return `${wrong} placed at ${bank}, which its rows do not hold ("${sentence.trim()}")`;
    }
  }
  return null;
}

/** "your joint account", "is a joint account", "joint account at …": a joint account this customer holds. */
const CLAIMS_HELD_JOINT =
  /\b(?:your|their)\s+joint\b|\bis a joint\b|\bjoint (?:account|saver)s? (?:at|with)\b/i;

/**
 * Claims in words (roadmap item 1). The figures check passes a reply whose
 * every figure is grounded, yet two replies on record (3 Nov, local models,
 * customer-001) said "The excess is not covered" when all of it is
 * protected, and named a joint account the customer does not have. This
 * checks the claims those incidents made against the evidence:
 * - joint_account_invented: the reply speaks of the customer's joint account,
 *   and the evidence holds none ("Joint account:" rows, "(joint)" labels).
 *   The coverage rule row "Joint accounts" is the rule, not an account.
 * - protection_contradicted: on a coverage answer, the reply says money is
 *   not protected when the evidence's "Not protected" is £0.00, or says all
 *   of it is protected when it is not. A sentence stated as a condition
 *   ("anything above the limit would not be protected") is not a claim;
 *   "£0.00 is not protected" agrees with a nil row; "fully protected" about
 *   named banks is checked against those banks' own rows. These two came
 *   from measuring the check on live local models (5 Nov 2026), where they
 *   were 9 of its 10 refusals.
 * - figure_wrong_bank: a figure the reply places at a bank is not that
 *   bank's own ("£155,000 held there" about Northfield, where £155,000 is
 *   the customer's total; seen twice on 5 Nov 2026).
 * A refused reply is replaced by the evidence-built one, as for figures.
 */
export const claimsVerifier: Verifier<AgentRunResult> = {
  id: "claims-supported",
  kind: "deterministic",
  async check(reply, result) {
    const rows = result.toolResult?.rows ?? [];
    // The customer's saved goal is evidence too: a note about "our joint account" may be restated.
    const goalNamesJoint = (result.goalFacts ?? []).some((fact) => /\bjoint\b/i.test(fact.value));
    const holdsJoint =
      goalNamesJoint ||
      rows.some(
        (row) =>
          row.label.startsWith("Joint account:") || /\(joint\)/i.test(`${row.label} ${row.value}`),
      );
    if (!holdsJoint && CLAIMS_HELD_JOINT.test(reply)) {
      return {
        passed: false,
        category: "joint_account_invented",
        reason: "reply speaks of a joint account the evidence does not hold",
      };
    }
    const wrongBank = figureAtWrongBank(reply, rows);
    if (wrongBank) return { passed: false, category: "figure_wrong_bank", reason: wrongBank };
    const notProtected = rows.find((row) => row.label === "Not protected")?.value;
    if (notProtected !== undefined) {
      const allProtected = notProtected.startsWith("£0.00");
      const banks = bankRowsOf(rows);
      for (const sentence of sentencesOf(reply)) {
        if (CONDITIONAL.test(sentence)) continue;
        if (allProtected && SAYS_NOT_PROTECTED.test(sentence) && !NIL_FIGURE.test(sentence)) {
          return {
            passed: false,
            category: "protection_contradicted",
            reason: `says money is not protected; evidence: none unprotected ("${sentence.trim()}")`,
          };
        }
        // "Your £5,000 at Harborview Savings is fully protected": a claim about the banks it names.
        const named = banks.filter(({ bank }) => sentence.includes(bank));
        const scopedAndTrue =
          named.length > 0 && named.every(({ fullyProtected }) => fullyProtected);
        if (
          !allProtected &&
          SAYS_ALL_PROTECTED.test(sentence) &&
          !NEGATED.test(sentence) &&
          !scopedAndTrue
        ) {
          return {
            passed: false,
            category: "protection_contradicted",
            reason: `says all of it is protected; evidence: ${notProtected} not protected ("${sentence.trim()}")`,
          };
        }
      }
    }
    return { passed: true, category: "none", reason: "claims supported by the evidence" };
  },
};

/**
 * The checks every model-written reply passes before it is served. Kept in
 * code, not configuration: a safety-floor check no client setting can remove.
 */
export const LIVE_REPLY_VERIFIERS: readonly Verifier<AgentRunResult>[] = [
  groundingVerifier,
  jointSplitVerifier,
  claimsVerifier,
];
