import type { ToolHint } from "./eunomia-agent.js";

/**
 * The questions a suggestion pill may send, one wording per meaning. A pill's
 * label IS the question it sends: the customer reads exactly what will appear
 * as their message, so a pill can never say one thing and ask another. Each
 * question routes to exactly one intent by the rule classifier
 * (customer-questions.test.ts), so a pill never lands on the ambiguous path.
 * Wording stays neutral: no pill ranks products or suggests where to put money.
 */
export const CUSTOMER_QUESTIONS = {
  balance: "What is my balance?",
  coverage: "Am I covered if a bank fails?",
  products: "What savings products are available?",
  compareProducts: "How do these products compare?",
  compareHoldings: "How do my savings compare with products listed on the platform?",
  /** The two charts (roadmap item 17); the customer picks which one to see. */
  interestHistory: "How much interest have my accounts paid each month?",
  accessTimeline: "When can I get to the money in my accounts?",
  spread: "Can you spread my savings?",
  withdrawals: "What are the withdrawal rules and notice periods?",
  spreadProtected: "Would this spread keep all my money protected?",
} as const;

export function questionPill(id: string, question: string): ToolHint {
  return { id, label: question, prompt: question };
}
