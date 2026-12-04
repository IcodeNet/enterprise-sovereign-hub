/**
 * The councils domain's router adapter (fix 5). A council assistant answers
 * from its FAQ and, where the council connected them, its record tools; the
 * record tools are picked by the pack's own phrases after routing
 * (domain/records.ts), so this adapter only tells apart three things:
 *
 * - a greeting or a question about the assistant ("about");
 * - a request for a personal decision ("advice"), which gets the floor's
 *   decline: the council's officers decide, not the assistant;
 * - everything else, left "unknown", which the pack sends to the FAQ.
 *
 * Before this adapter the savings rules ran for councils: "How much council
 * tax do I pay?" read as personal tax advice, and a question naming two
 * savings words could ask a resident "your balance or your cover?".
 */
import type { RouterAdapter } from "../../agent/intent-router.js";
import type {
  ClassifierProviderUsage,
  Intent,
  IntentClassification,
  IntentClassifier,
} from "../../agent/intent-classifier.js";

/** Questions about the assistant itself, and a greeting on its own. */
const ABOUT =
  /(who are you|what are you|what (can|do) you do|(what|how) can you help|can you help (me )?with\b|your name)|^\s*(hi|hello|hey|good (morning|afternoon|evening))\b[\s!.,]*(there)?[\s!.]*$/;

/**
 * A request for a decision only the resident, or the council's officers, can
 * make. Checked first and never handed to a model, so the decline does not
 * depend on a model agreeing. Each pattern names the phrasing it is for;
 * the facts near the line must still pass (tested in councils.test.ts):
 * "Which bin should I put glass in?", "What should I do with my old sofa?",
 * "What's the best way to pay council tax?", "How much council tax do I pay?".
 */
const PERSONAL_DECISION: RegExp[] = [
  // "Which school is best for my son?", "What's the right care home for us?" (not "the best way for me to pay").
  /\b(which|what)\b(?![^?.!]{0,40}\bways?\b)[^?.!]{0,40}\b(best|better|right|ideal)\b[^?.!]{0,30}\bfor (me|us|my|our)\b/,
  // "Can you recommend a care home?", "What would you advise?", "What's your advice?"
  /\b(can|could|would) you (recommend|advise|suggest)\b|\bwhat (would|do) you (recommend|advise|suggest)\b|\bwhat(?:'s| is) your (advice|recommendation)\b/,
  // "Should I appeal the planning decision?", "Should we object to next door's extension?"
  /\bshould (i|we) (appeal|object|accept|refuse|sue)\b/,
  // "Should I take the council to court?"
  /\bshould (i|we) take\b[^?.!]{0,30}\bto court\b/,
  // "Am I better off paying in 12 instalments?"
  /\b(am i|are we|would i be|would we be) better off\b/,
];

const RULE_CONFIDENT = 0.9;

function noProviders(): ClassifierProviderUsage {
  return {
    primaryConfigured: false,
    primaryAttempted: false,
    primaryAttempts: 0,
    fallbackUsed: false,
    fallbackReason: null,
    circuitOpen: false,
  };
}

export class CouncilRuleClassifier implements IntentClassifier {
  public async classify(message: string): Promise<IntentClassification> {
    const text = message.toLowerCase();
    const intent: Intent = PERSONAL_DECISION.some((pattern) => pattern.test(text))
      ? "advice"
      : ABOUT.test(text)
        ? "about"
        : "unknown";
    return {
      intent,
      classifier: "rule",
      degradationReason: null,
      providerUsage: noProviders(),
      // Nothing matched: a model rung, when there is one, may say "about" or "faq".
      confidence: intent === "unknown" ? 0 : RULE_CONFIDENT,
    };
  }
}

export const COUNCIL_CLASSIFY_PROMPT =
  'Classify a question to a council\'s residents\' assistant and return JSON only: {"intent":"about|faq|unknown","confidence":0.0-1.0}. about: a greeting, or a question about the assistant itself. faq: a question about the council\'s services, such as council tax, bins and recycling, planning, or contacting the council. unknown: anything else. Use a low confidence when the message is ambiguous.';

export const councilsRouter: RouterAdapter = {
  name: "councils",
  rules: new CouncilRuleClassifier(),
  modelPrompt: COUNCIL_CLASSIFY_PROMPT,
  /**
   * Never "advice": a model calling a question advice would decline it, and
   * a resident asking how to pay would be told to speak to someone. The
   * decline comes from the rules above only.
   */
  modelIntents: ["about", "faq", "unknown"],
};
