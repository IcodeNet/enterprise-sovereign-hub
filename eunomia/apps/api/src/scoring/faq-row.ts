/**
 * Scoring one FAQ question's turn against its labelled row
 * (docs/scenario-player-loop.md, step 1). Pure, shared by the eval suite and
 * the Scenario Player. Scored on what the customer was shown:
 *
 * - routed: the question reached the FAQ step;
 * - required: every passage the row needs is on the card;
 * - forbidden: no passage the row forbids (another customer type's twin) is;
 * - partial: a question asking for a value got none (answer-completeness).
 *
 * Two kinds of row are reported apart, never counted as failures: a
 * question the customer's own data answers better (a lookup that answers
 * is its pass), and a row for another customer type than the one signed in.
 */
import { answerCompleteness } from "../verify/answer-completeness.js";

export interface FaqRow {
  id: string;
  input: { question: string; segment: string };
  expected_output: { requiredUnits: string[]; forbiddenUnits: string[] };
  metadata: { status: string; kind: string; split?: string };
}

export interface FaqTurnBody {
  intent?: string;
  reply?: string;
  toolResult?: { rows?: Array<{ label: string; value: string }> } | null;
}

export interface FaqRowContext {
  /** The question as asked, placeholders filled. */
  question: string;
  /** Each unit's question as the card shows it, by unit id. */
  unitQuestions: Map<string, string>;
  /** The customer type the signed-in customer is. */
  segment: string;
  /** The intent that answers this row better than the FAQ, if any. */
  answeredBy?: string;
}

export interface FaqRowScore {
  /** "faq" scored as above; "lookup" answered from the customer's data; "business" waits for that sign-in. */
  group: "faq" | "lookup" | "business";
  routed: boolean;
  required: boolean;
  forbidden: boolean;
  partial: boolean;
  passed: boolean;
  shown: string[];
}

export function scoreFaqRow(row: FaqRow, body: FaqTurnBody, ctx: FaqRowContext): FaqRowScore {
  const shown = (body.toolResult?.rows ?? []).map((r) => r.label);
  const routed = body.intent === "faq";
  const required = row.expected_output.requiredUnits.every((unit) =>
    shown.includes(ctx.unitQuestions.get(unit) ?? `missing unit ${unit}`),
  );
  const forbidden = row.expected_output.forbiddenUnits.some((unit) =>
    shown.includes(ctx.unitQuestions.get(unit) ?? ""),
  );
  const partial =
    routed &&
    !answerCompleteness(ctx.question, {
      reply: body.reply ?? "",
      toolResult: body.toolResult?.rows ? { rows: body.toolResult.rows } : null,
    }).passed;
  const group = row.input.segment !== ctx.segment ? "business" : ctx.answeredBy ? "lookup" : "faq";
  return {
    group,
    routed,
    required,
    forbidden,
    partial,
    passed:
      group === "lookup"
        ? body.intent === ctx.answeredBy
        : routed && required && !forbidden && !partial,
    shown,
  };
}
