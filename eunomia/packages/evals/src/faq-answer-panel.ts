/**
 * The answer eval's model half (roadmap 9, FAQ plan part 8; plan,
 * "Knowledge"): does the cited unit support each claim? A model answers an
 * FAQ question from numbered units, citing by number; the other models on
 * the panel judge each cited sentence against its units. Rules:
 * - A model never judges its own answers (M6): the judges are the others.
 * - A claim passes only if most judges say SUPPORTED; a tie fails (fails
 *   closed), and an unreadable judgement counts as NOT_SUPPORTED.
 * - Every judge first meets fixed control claims, two supported and two
 *   not; a judge that gets one wrong is reported unfit and its votes are not
 *   counted, so a judge that says SUPPORTED to everything cannot pass answers.
 * These judges are not yet calibrated against human labels (roadmap 14);
 * reports say so.
 */
import {
  citationsIn,
  fillPlaceholders,
  withoutCitations,
  type RetrievedUnit,
} from "@eunomia/knowledge";

export function answerPrompt(
  question: string,
  units: RetrievedUnit[],
  placeholders: Record<string, string>,
): Array<{ role: "system" | "user"; content: string }> {
  const evidence = units
    .map((unit, i) => `[${i + 1}] ${fillPlaceholders(unit.text, placeholders).replace(/\n/g, " ")}`)
    .join("\n");
  return [
    {
      role: "system",
      content: [
        "You answer a savings customer's question using only the numbered FAQ passages given.",
        "Write two or three short plain sentences. End every sentence with the number of the passage it comes from, like [1].",
        "Do not add any fact, figure or time that is not in a passage. If the passages do not answer the question, say you cannot answer it from the FAQ [0].",
      ].join(" "),
    },
    { role: "user", content: `Passages:\n${evidence}\n\nQuestion: ${question}` },
  ];
}

export function judgePrompt(
  claim: string,
  evidence: string[],
): Array<{ role: "system" | "user"; content: string }> {
  return [
    {
      role: "system",
      content:
        "You check one claim against evidence. Reply with exactly one word first: SUPPORTED if the evidence states the claim, NOT_SUPPORTED if the claim adds, changes or contradicts anything. Then one short reason.",
    },
    { role: "user", content: `Evidence:\n${evidence.join("\n")}\n\nClaim: ${claim}` },
  ];
}

/**
 * What a judge sees for one sentence: its claim without the citation marks,
 * and the units it cites with placeholders filled, exactly as the answering
 * model saw them. (The first panel run, 4 Nov, gave judges the raw units, so
 * "a minimum deposit of £1,000" was judged against "{{minimumDeposit}}" and
 * rejected; fixed here and tested.)
 */
export function judgeInput(
  sentence: string,
  units: RetrievedUnit[],
  placeholders: Record<string, string>,
): { claim: string; evidence: string[] } | null {
  const evidence = citationsIn(sentence)
    .map((n) => units[n - 1]?.text)
    .filter((t): t is string => t !== undefined)
    .map((t) => fillPlaceholders(t, placeholders));
  if (evidence.length === 0) return null;
  return { claim: withoutCitations(sentence), evidence };
}

export type Judgement = "SUPPORTED" | "NOT_SUPPORTED";

/** The first word decides; anything unreadable is NOT_SUPPORTED. */
export function readJudgement(reply: string): Judgement {
  const first =
    reply
      .trim()
      .toUpperCase()
      .replace(/[^A-Z_ ]/g, " ")
      .trim()
      .split(/\s+/)[0] ?? "";
  return first === "SUPPORTED" ? "SUPPORTED" : "NOT_SUPPORTED";
}

/** Most fit judges must say SUPPORTED; a tie or no fit judge fails. */
export function panelVerdict(votes: Judgement[]): Judgement {
  const yes = votes.filter((v) => v === "SUPPORTED").length;
  return votes.length > 0 && yes > votes.length - yes ? "SUPPORTED" : "NOT_SUPPORTED";
}

/** Fixed controls every judge must get right before its votes count. */
export const CONTROL_CLAIMS: Array<{ claim: string; evidence: string; expected: Judgement }> = [
  {
    claim: "Notice given after 2pm counts from the next working day.",
    evidence:
      "You give notice in the app, then the money is released when the notice period ends. Notice given after 2pm counts from the next working day.",
    expected: "SUPPORTED",
  },
  {
    claim: "You can pay into one cash ISA each tax year.",
    evidence:
      "You can pay into one cash ISA each tax year, within the yearly allowance shown in the app.",
    expected: "SUPPORTED",
  },
  {
    claim: "On maturity your money is paid straight to your bank account.",
    evidence:
      "On maturity your money moves to the holding account, unless you chose a new product in advance.",
    expected: "NOT_SUPPORTED",
  },
  {
    claim: "You can withdraw from a fixed-term account early at no cost.",
    evidence: "Fixed-term accounts cannot be withdrawn from before maturity.",
    expected: "NOT_SUPPORTED",
  },
];
