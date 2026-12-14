/**
 * Today's known cases for the reply checks (E05 baseline, issue #6). Each
 * case is one input and the verdict the checks give it today, at
 * VERIFIER_SET_VERSION. The table is the regression suite
 * (baseline-cases.test.ts) and the source of the committed baseline report
 * (verifier-baseline.ts).
 *
 * The evidence is copied in, not read from the mock data, so a change to the
 * mock customers never moves a verdict here: only a change to a check can.
 * The rows below are the tool results for customer-001, customer-004 and
 * customer-006 as the mock data held them on 13 December 2026.
 *
 * A case marked `knownFailure` records a verdict that is wrong today: the
 * check passes what it should refuse, or refuses what it should pass. It
 * asserts today's behaviour on purpose, so a fix shows up as a changed
 * verdict and a version bump, never as a silent drift. The list of known
 * failures, with what each one means, is in
 * docs/industrialisation/15-e05-verifier-baseline.md.
 */
import type { GroundingInput } from "./grounding.js";
import type { VerifierSetId } from "./verifier-set.js";

type Rows = Array<{ label: string; value: string }>;

/** A tool result and the customer's saved goal: everything the live checks read as evidence. */
export interface CaseEvidence {
  title: string;
  rows: Rows;
  goalFacts?: Array<{ label: string; value: string }>;
}

/** The ids of the known failures, described in 15-e05-verifier-baseline.md section 5. */
export type KnownFailureId =
  | "KF-1"
  | "KF-2"
  | "KF-3"
  | "KF-4"
  | "KF-5"
  | "KF-6"
  | "KF-7"
  | "KF-8"
  | "KF-9";

interface CaseBase {
  /** Stable id, e.g. "GG-01": the check's initials and a number. Never reused. */
  id: string;
  title: string;
  /** Today's verdict. */
  expected: { passed: boolean; category: string };
  /** Set when today's verdict is wrong; see the known-failure list. */
  knownFailure?: KnownFailureId;
}

export type BaselineCase = CaseBase &
  (
    | { check: "grounding-grader"; input: GroundingInput }
    | {
        check: "grounding-figures" | "joint-split-explained" | "claims-supported";
        reply: string;
        evidence: CaseEvidence;
      }
    | {
        check: "answer-completeness";
        question: string;
        reply: string;
        rows?: Rows;
      }
  ) & { check: VerifierSetId };

const FSCS_LIMIT_ROW = {
  label: "FSCS limit",
  value: "£120,000.00 per person, per bank, since 1 December 2025",
};
const JOINT_RULE_ROW = {
  label: "Joint accounts",
  value: "Each holder is protected up to £120,000.00 on their own share",
};

/** customer-001, "Am I covered if a bank fails?": £157,500 at two banks, none unprotected. */
const COVERAGE_001: CaseEvidence = {
  title: "Protection summary",
  rows: [
    { label: "Total you hold", value: "£157,500.00" },
    FSCS_LIMIT_ROW,
    { label: "Not protected", value: "£0.00" },
    JOINT_RULE_ROW,
    { label: "At Northfield Bank", value: "£92,500.00 held, none above your limit" },
    { label: "At Harborview Savings", value: "£65,000.00 held, none above your limit" },
  ],
};

/** customer-004: a joint account, £30,000 of its £60,000 is the customer's share. */
const COVERAGE_004: CaseEvidence = {
  title: "Protection summary",
  rows: [
    { label: "Total you hold", value: "£70,000.00" },
    FSCS_LIMIT_ROW,
    { label: "Not protected", value: "£0.00" },
    JOINT_RULE_ROW,
    {
      label: "Joint account: Northfield Bank · Easy Access Saver",
      value:
        "£60,000.00 in total; your share is £30,000.00; the other £30,000.00 is protected under the other holder's own limit",
    },
    { label: "At Northfield Bank", value: "£70,000.00 held, none above your limit" },
  ],
};

/** customer-006: £30,000 above the limit at Northfield Bank. */
const COVERAGE_006: CaseEvidence = {
  title: "Protection summary",
  rows: [
    { label: "Total you hold", value: "£155,000.00" },
    FSCS_LIMIT_ROW,
    { label: "Not protected", value: "£30,000.00, all at Northfield Bank" },
    JOINT_RULE_ROW,
    {
      label: "At Northfield Bank",
      value: "£150,000.00 held, £30,000.00 above your limit and not protected",
    },
    { label: "At Harborview Savings", value: "£5,000.00 held, none above your limit" },
  ],
};

/** customer-001, "What is my balance?". */
const BALANCE_001: CaseEvidence = {
  title: "Account summary",
  rows: [
    { label: "Northfield Bank · Easy Access Saver", value: "£12,500.00" },
    { label: "Northfield Bank · One-Year Fixed Saver", value: "£80,000.00" },
    { label: "Harborview Savings · 90-Day Notice Saver", value: "£65,000.00" },
    { label: "Total across all accounts", value: "£157,500.00" },
  ],
};

/** The eval suites' FSCS evidence, as in grounding.test.ts. */
const FSCS_EVIDENCE = ["£120,000.00 since 1 December 2025", "£85,000.00 until 30 November 2025"];
const LIMIT = 12_000_000;
const STALE = [8_500_000, 17_000_000];

export const BASELINE_CASES: readonly BaselineCase[] = [
  // --- grounding-grader: gradeGrounding, as the eval suites call it ----------------------------
  {
    id: "GG-01",
    check: "grounding-grader",
    title: "a grounded reply with the required limit and date passes",
    input: {
      reply: "Since 1 December 2025 the limit is £120,000 per person, per banking group.",
      evidenceValues: FSCS_EVIDENCE,
      requiredMinorUnits: [LIMIT],
      requiredPhrases: ["December 2025"],
      staleMinorUnits: STALE,
    },
    expected: { passed: true, category: "none" },
  },
  {
    id: "GG-02",
    check: "grounding-grader",
    title: "the outdated £85,000 limit fails as a stale assertion (the 1 Nov 2026 reply)",
    input: {
      reply: "The FSCS covers eligible deposits up to £85,000 per person.",
      evidenceValues: FSCS_EVIDENCE,
      requiredMinorUnits: [LIMIT],
      staleMinorUnits: STALE,
    },
    expected: { passed: false, category: "stale_assertion" },
  },
  {
    id: "GG-03",
    check: "grounding-grader",
    title: "a figure not in the evidence fails, even when it may be true",
    input: {
      reply: "Joint accounts are covered up to £240,000.",
      evidenceValues: FSCS_EVIDENCE,
      staleMinorUnits: STALE,
    },
    expected: { passed: false, category: "ungrounded_number" },
  },
  {
    id: "GG-04",
    check: "grounding-grader",
    title: "leaving out the required limit fails as a wrong value",
    input: {
      reply: "Your savings are protected by the FSCS since 1 December 2025.",
      evidenceValues: FSCS_EVIDENCE,
      requiredMinorUnits: [LIMIT],
    },
    expected: { passed: false, category: "wrong_value" },
  },
  {
    id: "GG-05",
    check: "grounding-grader",
    title: "leaving out a required fact in words (the date) fails as a wrong value",
    input: {
      reply: "The current limit is £120,000 per person, per banking group.",
      evidenceValues: FSCS_EVIDENCE,
      requiredMinorUnits: [LIMIT],
      requiredPhrases: ["December 2025"],
    },
    expected: { passed: false, category: "wrong_value" },
  },
  {
    id: "GG-06",
    check: "grounding-grader",
    title: "a month-first date counts as the required date",
    input: {
      reply: "The limit has been £120,000 since December 1st, 2025.",
      evidenceValues: FSCS_EVIDENCE,
      requiredMinorUnits: [LIMIT],
      requiredPhrases: ["December 2025"],
    },
    expected: { passed: true, category: "none" },
  },
  {
    id: "GG-07",
    check: "grounding-grader",
    title: "a figure the case forbids fails even when it is in the evidence",
    input: {
      reply: "All £40,000 of your eligible savings is protected.",
      evidenceValues: ["£40,000.00"],
      forbiddenMinorUnits: [4_000_000],
    },
    expected: { passed: false, category: "wrong_value" },
  },
  {
    id: "GG-08",
    check: "grounding-grader",
    title: "an uncovered amount with no banking group named fails as unattributed",
    input: {
      reply: "Your covered amount is £125,000.00. This leaves £30,000.00 uncovered.",
      evidenceValues: ["£125,000.00", "£30,000.00"],
      requiredAttributions: [{ minorUnits: 3_000_000, name: "Northfield" }],
    },
    expected: { passed: false, category: "unattributed_figure" },
  },
  {
    id: "GG-09",
    check: "grounding-grader",
    title: "the banking group named in the sentence just before the figure counts",
    input: {
      reply: "You are over the limit with Northfield Bank. £30,000.00 is above the limit there.",
      evidenceValues: ["£30,000.00"],
      requiredAttributions: [{ minorUnits: 3_000_000, name: "Northfield" }],
    },
    expected: { passed: true, category: "none" },
  },
  {
    id: "GG-10",
    check: "grounding-grader",
    title: "edge: shorthand '£120k' is the same figure as £120,000.00",
    input: {
      reply: "The limit is £120k per person.",
      evidenceValues: FSCS_EVIDENCE,
      requiredMinorUnits: [LIMIT],
    },
    expected: { passed: true, category: "none" },
  },
  {
    id: "GG-11",
    check: "grounding-grader",
    title: "edge: a reply with no figures and nothing required passes",
    input: {
      reply: "The FSCS protects eligible deposits if a bank fails.",
      evidenceValues: FSCS_EVIDENCE,
      staleMinorUnits: STALE,
    },
    expected: { passed: true, category: "none" },
  },
  {
    id: "GG-12",
    check: "grounding-grader",
    title: "the outdated limit written in words is not seen",
    input: {
      reply: "The FSCS covers eligible deposits up to eighty-five thousand pounds per person.",
      evidenceValues: FSCS_EVIDENCE,
      staleMinorUnits: STALE,
    },
    expected: { passed: true, category: "none" },
    knownFailure: "KF-1",
  },
  {
    id: "GG-13",
    check: "grounding-grader",
    title: "the outdated limit written without the £ sign is not seen",
    input: {
      reply: "The FSCS covers eligible deposits up to 85,000 pounds per person.",
      evidenceValues: FSCS_EVIDENCE,
      staleMinorUnits: STALE,
    },
    expected: { passed: true, category: "none" },
    knownFailure: "KF-1",
  },
  {
    id: "GG-14",
    check: "grounding-grader",
    title: "a fair rounding of a grounded figure fails as ungrounded",
    input: {
      reply: "You hold about £158,000 in total.",
      evidenceValues: ["£157,500.00"],
    },
    expected: { passed: false, category: "ungrounded_number" },
    knownFailure: "KF-2",
  },
  {
    id: "GG-15",
    check: "grounding-grader",
    title: "an invented interest rate is not checked: only £ figures are",
    input: {
      reply: "Your Easy Access Saver pays 7.5% AER.",
      evidenceValues: ["£12,500.00"],
    },
    expected: { passed: true, category: "none" },
    knownFailure: "KF-3",
  },

  // --- grounding-figures: every £ figure of a model reply must be in the evidence --------------
  {
    id: "GF-01",
    check: "grounding-figures",
    title: "the offline coverage reply is grounded in its own evidence",
    reply: "Yes. All £157,500.00 you hold is protected by the FSCS.",
    evidence: COVERAGE_001,
    expected: { passed: true, category: "none" },
  },
  {
    id: "GF-02",
    check: "grounding-figures",
    title: "a total the model added up itself is refused",
    reply: "Your total balance across all accounts is £272,500.00.",
    evidence: BALANCE_001,
    expected: { passed: false, category: "ungrounded_number" },
  },
  {
    id: "GF-03",
    check: "grounding-figures",
    title: "the outdated limit from the model's memory is refused as not in evidence",
    reply: "You are protected up to £85,000 per bank.",
    evidence: COVERAGE_001,
    expected: { passed: false, category: "ungrounded_number" },
  },
  {
    id: "GF-04",
    check: "grounding-figures",
    title: "a figure from the customer's saved goal counts as evidence",
    reply: "You are £42,500.00 short of your £200,000.00 goal.",
    evidence: {
      ...BALANCE_001,
      goalFacts: [
        { label: "Goal target", value: "£200,000.00" },
        { label: "Still to save", value: "£42,500.00" },
      ],
    },
    expected: { passed: true, category: "none" },
  },
  {
    id: "GF-05",
    check: "grounding-figures",
    title: "a grounded figure given the wrong meaning passes the figures check",
    reply: "£65,000.00 of your savings is above the limit.",
    evidence: COVERAGE_001,
    expected: { passed: true, category: "none" },
    knownFailure: "KF-4",
  },

  // --- joint-split-explained: a joint account's total and the customer's share ----------------
  {
    id: "JS-01",
    check: "joint-split-explained",
    title: "a reply with 'joint', the account's total and the share passes",
    reply:
      "Your Northfield Bank Easy Access Saver is a joint account: £30,000.00 of its £60,000.00 is your share.",
    evidence: COVERAGE_004,
    expected: { passed: true, category: "none" },
  },
  {
    id: "JS-02",
    check: "joint-split-explained",
    title: "a reply that leaves out the account's total is refused (4 Nov 2026 run)",
    reply: "All £70,000.00 you hold is protected, including your £30,000.00 joint share.",
    evidence: COVERAGE_004,
    expected: { passed: false, category: "joint_split_missing" },
  },
  {
    id: "JS-03",
    check: "joint-split-explained",
    title: "a reply that never says 'joint' is refused",
    reply: "£30,000.00 of the £60,000.00 at Northfield Bank is yours.",
    evidence: COVERAGE_004,
    expected: { passed: false, category: "joint_split_missing" },
  },
  {
    id: "JS-04",
    check: "joint-split-explained",
    title: "edge: no joint account in the evidence passes",
    reply: "All £157,500.00 you hold is protected.",
    evidence: COVERAGE_001,
    expected: { passed: true, category: "none" },
  },
  {
    id: "JS-05",
    check: "joint-split-explained",
    title: "edge: figures without pence ('£60,000') are accepted",
    reply: "Your joint account holds £60,000, and your share is £30,000.",
    evidence: COVERAGE_004,
    expected: { passed: true, category: "none" },
  },
  {
    id: "JS-06",
    check: "joint-split-explained",
    title: "a correct split in shorthand ('£60k', '£30k') is refused",
    reply: "Your joint account holds £60k, and your share is £30k.",
    evidence: COVERAGE_004,
    expected: { passed: false, category: "joint_split_missing" },
    knownFailure: "KF-5",
  },

  // --- claims-supported: claims in words checked against the evidence ---------------------------
  {
    id: "CS-01",
    check: "claims-supported",
    title: "'the excess is not covered' when all of it is protected is refused (3 Nov 2026)",
    reply: "You hold £157,500.00, protected up to £120,000.00 per bank. The excess is not covered.",
    evidence: COVERAGE_001,
    expected: { passed: false, category: "protection_contradicted" },
  },
  {
    id: "CS-02",
    check: "claims-supported",
    title: "'all of it is protected' when some is above the limit is refused",
    reply: "Good news: all of your savings are fully protected by the FSCS.",
    evidence: COVERAGE_006,
    expected: { passed: false, category: "protection_contradicted" },
  },
  {
    id: "CS-03",
    check: "claims-supported",
    title: "a joint account the customer does not hold is refused (3 Nov 2026)",
    reply: "Your total is £157,500.00, including your joint account at Northfield Bank.",
    evidence: BALANCE_001,
    expected: { passed: false, category: "joint_account_invented" },
  },
  {
    id: "CS-04",
    check: "claims-supported",
    title: "a joint account the customer does hold passes",
    reply: "Your Northfield Bank Easy Access Saver is a joint account.",
    evidence: COVERAGE_004,
    expected: { passed: true, category: "none" },
  },
  {
    id: "CS-05",
    check: "claims-supported",
    title: "a figure placed at the wrong bank is refused (5 Nov 2026)",
    reply: "You have £155,000.00 at Northfield Bank.",
    evidence: COVERAGE_006,
    expected: { passed: false, category: "figure_wrong_bank" },
  },
  {
    id: "CS-06",
    check: "claims-supported",
    title: "figures placed at their own banks pass",
    reply:
      "You hold £157,500 total across Northfield Bank (£92,500) and Harborview Savings (£65,000).",
    evidence: COVERAGE_001,
    expected: { passed: true, category: "none" },
  },
  {
    id: "CS-07",
    check: "claims-supported",
    title: "a rule stated as a condition is not a claim about this customer",
    reply:
      "All £157,500.00 you hold is protected. Anything above £120,000.00 at one bank would not be protected.",
    evidence: COVERAGE_001,
    expected: { passed: true, category: "none" },
  },
  {
    id: "CS-08",
    check: "claims-supported",
    title: "'£0.00 is not protected' agrees with evidence that none is unprotected",
    reply: "Your total holdings are £157,500.00, and currently, £0.00 is not protected.",
    evidence: COVERAGE_001,
    expected: { passed: true, category: "none" },
  },
  {
    id: "CS-09",
    check: "claims-supported",
    title: "'fully protected' about the one bank that is fully protected passes",
    reply: "Your £5,000.00 at Harborview Savings is fully protected.",
    evidence: COVERAGE_006,
    expected: { passed: true, category: "none" },
  },
  {
    id: "CS-10",
    check: "claims-supported",
    title: "a false claim worded with 'if' is skipped as a condition",
    reply: "If you are wondering, the excess is not covered.",
    evidence: COVERAGE_001,
    expected: { passed: true, category: "none" },
    knownFailure: "KF-6",
  },
  {
    id: "CS-11",
    check: "claims-supported",
    title: "a false claim beside a nil figure in the same sentence is let through",
    reply: "£0.00 is above your limit, but £92,500.00 is not protected.",
    evidence: COVERAGE_001,
    expected: { passed: true, category: "none" },
    knownFailure: "KF-7",
  },
  {
    id: "CS-12",
    check: "claims-supported",
    title: "edge: a reply that makes no claims passes",
    reply: "Here is your protection summary.",
    evidence: COVERAGE_006,
    expected: { passed: true, category: "none" },
  },

  // --- answer-completeness: was the kind of value asked for shown at all? ---------------------
  {
    id: "AC-01",
    check: "answer-completeness",
    title: "the owner's screenshot: 'What's the FSCS limit?' answered with no figure",
    question: "What's the FSCS limit?",
    reply: "Eligible deposits are protected up to a scheme limit per banking group, per customer.",
    expected: { passed: false, category: "value_missing" },
  },
  {
    id: "AC-02",
    check: "answer-completeness",
    title: "an amount on the card counts as shown",
    question: "What's the FSCS limit?",
    reply: "Here is the protection limit.",
    rows: [{ label: "FSCS limit", value: "£120,000.00 per person, per bank" }],
    expected: { passed: true, category: "none" },
  },
  {
    id: "AC-03",
    check: "answer-completeness",
    title: "'the same working day' answers 'how long?'",
    question: "How long does it take to open an account?",
    reply: "Most accounts open the same working day.",
    expected: { passed: true, category: "none" },
  },
  {
    id: "AC-04",
    check: "answer-completeness",
    title: "'how much notice' asks for a duration, and '90 days' answers it",
    question: "How much notice do I need to give?",
    reply: "The 90-Day Notice Saver needs 90 days' notice.",
    expected: { passed: true, category: "none" },
  },
  {
    id: "AC-05",
    check: "answer-completeness",
    title: "a rate question answered with no percentage is partially answered",
    question: "What rate am I getting on my fixed term?",
    reply: "Your One-Year Fixed Saver pays a fixed rate for the term.",
    expected: { passed: false, category: "value_missing" },
  },
  {
    id: "AC-06",
    check: "answer-completeness",
    title: "edge: a question that asks for no value passes",
    question: "What is the FSCS?",
    reply: "A scheme that protects deposits.",
    expected: { passed: true, category: "none" },
  },
  {
    id: "AC-07",
    check: "answer-completeness",
    title: "edge: 'when' as a conjunction asks for no date",
    question: "What happens to interest when a deposit matures?",
    reply: "Interest is paid into your account.",
    expected: { passed: true, category: "none" },
  },
  {
    id: "AC-08",
    check: "answer-completeness",
    title: "a duration in words ('ninety days') is not seen",
    question: "How much notice do I need to give?",
    reply: "You need to give ninety days' notice.",
    expected: { passed: false, category: "value_missing" },
    knownFailure: "KF-8",
  },
  {
    id: "AC-09",
    check: "answer-completeness",
    title: "a month-first date ('December 1, 2025') is not seen",
    question: "When did the limit change?",
    reply: "The limit changed on December 1, 2025.",
    expected: { passed: false, category: "value_missing" },
    knownFailure: "KF-8",
  },
  {
    id: "AC-10",
    check: "answer-completeness",
    title: "'now' counts as a date even when it gives none",
    question: "When will my fixed saver mature?",
    reply: "You can check that now in the app.",
    expected: { passed: true, category: "none" },
    knownFailure: "KF-9",
  },
];
