/**
 * Model-free retrieval scoring (roadmap 9, FAQ plan part 5): five failure
 * classes judged from the retrieved units alone, no model needed.
 * - missing: a required unit was not retrieved.
 * - fragmented: a required passage is not in the retrieved context.
 * - distractor: a look-alike or wrong-customer-type unit was retrieved.
 * - relation_lost: two linked units were not both retrieved.
 * - noise: the context is over its budget (tokens estimated as characters / 4).
 * The sixth class, wrong evidence, needs the answer and is judged later.
 */
export type RetrievalFailureClass =
  | "missing"
  | "fragmented"
  | "distractor"
  | "relation_lost"
  | "noise";

export interface RetrievalExpectation {
  requiredUnits: string[];
  forbiddenUnits?: string[];
  requiredSpans?: Array<{ unit: string; text: string }>;
  requiredLinks?: Array<{ from: string; to: string }>;
  contextBudgetTokens: number;
}

export interface RetrievedUnit {
  id: string;
  /** The text placed in the model's context for this unit. */
  text: string;
}

export interface RetrievalScore {
  passed: boolean;
  failures: Array<{ class: RetrievalFailureClass; detail: string }>;
}

export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

export function scoreRetrieval(
  expected: RetrievalExpectation,
  retrieved: RetrievedUnit[],
): RetrievalScore {
  const failures: RetrievalScore["failures"] = [];
  const ids = new Set(retrieved.map((u) => u.id));
  const context = retrieved.map((u) => u.text).join("\n");
  for (const unit of expected.requiredUnits) {
    if (!ids.has(unit)) failures.push({ class: "missing", detail: unit });
  }
  for (const span of expected.requiredSpans ?? []) {
    if (ids.has(span.unit) && !context.includes(span.text)) {
      failures.push({ class: "fragmented", detail: `${span.unit}: "${span.text}"` });
    }
  }
  for (const unit of expected.forbiddenUnits ?? []) {
    if (ids.has(unit)) failures.push({ class: "distractor", detail: unit });
  }
  for (const link of expected.requiredLinks ?? []) {
    if (!(ids.has(link.from) && ids.has(link.to))) {
      failures.push({ class: "relation_lost", detail: `${link.from} -> ${link.to}` });
    }
  }
  const tokens = estimateTokens(context);
  if (tokens > expected.contextBudgetTokens) {
    failures.push({
      class: "noise",
      detail: `${tokens} tokens over a ${expected.contextBudgetTokens} budget`,
    });
  }
  return { passed: failures.length === 0, failures };
}
