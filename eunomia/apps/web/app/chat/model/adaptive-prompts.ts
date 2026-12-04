import type { AdaptiveMemoryState } from "./adaptive-memory";

export type AdaptivePrompt = { id: string; label: string; prompt: string };

const MAX_PROMPTS = 4;

/**
 * The questions a pill may send, one wording per meaning, kept word for word
 * the same as the API's CUSTOMER_QUESTIONS (apps/api/src/agent/customer-questions.ts),
 * where a test checks each routes to exactly one intent. A pill's label IS
 * the question it sends: the customer reads exactly what will appear as their
 * message, so a catchier label can never ask something else.
 */
export const CUSTOMER_QUESTIONS = {
  balance: "What is my balance?",
  coverage: "Am I covered if a bank fails?",
  products: "What savings products are available?",
  compareProducts: "How do these products compare?",
  spreadProtected: "Would this spread keep all my money protected?",
} as const;

/** "  How do these products compare? " and "how do these products compare" are the same question. */
function sameQuestion(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[?.!\s]+$/, "");
}

/**
 * A pill never offers a question the customer has already asked in this
 * thread: clicking it would repeat an answer already on screen. Applied to
 * the composer's pills and to each reply's own pills, which the API picks
 * without the conversation (it keeps no history yet, roadmap item 11).
 */
export function withoutAsked<T extends { prompt: string }>(items: T[], asked: string[]): T[] {
  const askedSet = new Set(asked.map(sameQuestion));
  return items.filter((item) => !askedSet.has(sameQuestion(item.prompt)));
}

function questionPrompt(id: string, question: string): AdaptivePrompt {
  return { id, label: question, prompt: question };
}

/** Starter pills shown on an empty thread. */
const COLD_START_PROMPTS: AdaptivePrompt[] = [
  questionPrompt("adaptive-cold-balance", CUSTOMER_QUESTIONS.balance),
  questionPrompt("adaptive-cold-coverage", CUSTOMER_QUESTIONS.coverage),
  questionPrompt("adaptive-cold-products", CUSTOMER_QUESTIONS.products),
];

/** Suggestion for the tool that answered last, if we have one for it. */
function nextStepAfterTool(tool: string | null): AdaptivePrompt | null {
  if (tool === "getAccountDetails") {
    return questionPrompt("adaptive-last-tool-balance", CUSTOMER_QUESTIONS.coverage);
  }
  if (tool === "getFscsCoverage") {
    return questionPrompt("adaptive-last-tool-coverage", CUSTOMER_QUESTIONS.products);
  }
  if (tool === "getAvailableProducts") {
    return questionPrompt("adaptive-last-tool-products", CUSTOMER_QUESTIONS.compareProducts);
  }
  return null;
}

/**
 * Picks up to four follow-up prompts from what happened in this session.
 * With no history it falls back to two fixed starter prompts. Prompts with the
 * same text are shown once, so mixed signals never produce duplicate pills.
 */
export function buildAdaptivePrompts(
  state: AdaptiveMemoryState,
  asked: string[] = [],
): AdaptivePrompt[] {
  const prompts: AdaptivePrompt[] = [];

  if (state.hasPendingApproval) {
    prompts.push(questionPrompt("adaptive-pending-approval", CUSTOMER_QUESTIONS.balance));
  }

  if (state.hasOpenChallenge) {
    prompts.push(questionPrompt("adaptive-open-challenge", CUSTOMER_QUESTIONS.coverage));
  }

  const afterTool = nextStepAfterTool(state.lastSuccessfulTool);
  if (afterTool) prompts.push(afterTool);

  if (state.recentIntents.includes("portfolio")) {
    prompts.push(questionPrompt("adaptive-recent-portfolio", CUSTOMER_QUESTIONS.spreadProtected));
  }

  if (state.recentIntents.includes("faq")) {
    prompts.push(questionPrompt("adaptive-recent-faq", CUSTOMER_QUESTIONS.products));
  }

  const acceptedPrompt = state.acceptedFollowUps[0];
  if (acceptedPrompt) {
    prompts.push(questionPrompt("adaptive-repeat-last-follow-up", acceptedPrompt));
  }

  const unasked = withoutAsked(prompts, asked);
  // Every signal pointed at something already asked: offer the starters not yet asked instead.
  const chosen = unasked.length > 0 ? unasked : withoutAsked(COLD_START_PROMPTS, asked);

  const byPromptText = new Map<string, AdaptivePrompt>();
  for (const prompt of chosen) {
    if (!byPromptText.has(prompt.prompt)) byPromptText.set(prompt.prompt, prompt);
  }
  return Array.from(byPromptText.values()).slice(0, MAX_PROMPTS);
}

/**
 * An empty thread always gets the starter pills. Remembered signals (an open
 * challenge, a pending approval) refer to turns the customer can no longer see,
 * so a pill like "Check protection while challenge is open" would read as a bug.
 */
export function promptsForThread(
  state: AdaptiveMemoryState,
  threadIsEmpty: boolean,
  asked: string[] = [],
): AdaptivePrompt[] {
  return threadIsEmpty ? [...COLD_START_PROMPTS] : buildAdaptivePrompts(state, asked);
}
