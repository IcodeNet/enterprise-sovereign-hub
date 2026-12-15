/**
 * The savings domain's router adapter (fix 5, owner 2026-11-26): its own
 * rules, the model rungs' prompt and the intents a model may answer. Moved
 * unchanged from the core's intent classifier, so savings routing is exactly
 * what it was; the core (agent/intent-router.ts) only knows the contract.
 *
 * The code lives under the API's src, not in domains/savings/, because
 * domains/ holds data only: code there would be outside the type check and
 * the build.
 */
import { createHash } from "node:crypto";
// The savings domain's goal feature registers itself with the core as it
// loads (E01 PR 6). This router is the savings code the core loads today;
// PR 4's savings bootstrap will take this line over.
import "../../goals/goals-feature.js";
import type { RouterAdapter } from "../../agent/intent-router.js";
import type {
  ClassifierProviderUsage,
  Intent,
  IntentClassification,
  IntentClassifier,
} from "../../agent/intent-classifier.js";

/**
 * A bank failing ("my bank fails", "goes bust", "goes under") is a protection
 * question, even put as "what if…", which otherwise reads as a simulation;
 * "bank transfer failed" and the like are not.
 */
const BANK_FAILURE =
  /\bbanks?\b(?! (?:transfer|details|holiday))[^?.!]{0,25}\b(?:fails?|failed|failing|goes bust|go bust|collapses?|collapsed|goes under|go under)\b/;

/**
 * "How much of my savings is covered?" asks how much is protected, though
 * "how much" alone reads as a balance question. Two questions joined by "and"
 * ("how much is in my account and is it protected?") stay an either/or.
 */
const HOW_MUCH_PROTECTED =
  /\bhow much\b(?:(?! and )[^?.!]){0,40}\b(?:is|are)\s+(?:\w+\s+){0,2}(?:covered|protected)\b/;

/**
 * A question for the protection limit's value ("what's the FSCS limit?",
 * "how much does the FSCS protect?"). Sent to the FAQ as a general question,
 * it was answered with a passage naming no figure (owner review
 * 2026-11-06: partially answered); the limit comes from the protection rule
 * with its date (plan, safety floor), so it is a coverage lookup, answered
 * with the limit only, never the customer's own figures.
 */
export const LIMIT_ASKED =
  /\blimits?\b|\bhow much (?:does|do|will|would|can) (?:the )?(?:fscs|scheme|it)\b[^?.!]{0,20}\b(?:protect|cover|pay|guarantee)/;

/**
 * When the customer's own money matures or can be withdrawn ("when does my
 * fixed term mature?", "the most I could withdraw from my account") is a
 * lookup of their accounts, not the general FAQ passage on maturity: the
 * FAQ rule's "matur" and "withdraw" took these, and "my products" added a
 * second match, so the customer was asked which they meant (routing eval,
 * 2026-11-06). Only a question for a date or an amount: "what happens
 * when my fixed term matures?" asks how maturity works, and stays the FAQ's.
 */
/**
 * The customer's own rate ("what rate am I getting on my fixed term?", "how
 * much interest is my account earning?", "is my current fixed rate the best
 * one you offer?"): answered from the holdings comparison, the one reply that
 * shows each held account's own rate. Before, these got the product list,
 * whose rates are not theirs (routing eval, 2026-11-06). Interest already
 * paid ("how much interest has my account paid?") is the interest history.
 * Shared with the agent, which picks the comparison with the same test.
 */
export const OWN_RATE_QUESTION =
  /\b(?:what|which|how much)\b[^?.!]{0,30}\b(?:rate|interest)\b[^?.!]{0,40}\b(?:my|am i|i'm)\b|\b(?:my|am i)\b[^?.!]{0,40}\b(?:rates?|earning)\b/i;
const INTEREST_PAID = /\binterest\b[^?.!]*\b(?:paid|earned|each month|so far|history|last)\b/;
/**
 * The customer's holdings, as a whole or one account: "what products do I
 * have?", "a summary of my savings", "tell me everything about my fixed
 * term", "pull up the details on … for me".
 */
const OWN_HOLDINGS =
  /\b(?:products|accounts|savings) (?:do|did) (?:i|we) (?:have|hold)\b|\bsummary of (?:my|our) (?:savings|accounts|money)\b|\btell me (?:everything |more )?about (?:my|our)\b|\bdetails (?:on|of|for)\b[^?.!]{0,80}\bfor (?:me|us)\b|\bdetails (?:on|of|for) (?:my|our)\b/;

const DATE_OR_AMOUNT_CUE =
  /\b(?:when|which|how (?:many|long|much)|dates?|until|maximum|most|next \d+)\b/;
/**
 * How something works, not a date of the customer's own money: "what
 * happens when ...", "how do withdrawals work?", "how long do withdrawals
 * take?" (a process time, not when their money arrives; the FAQ through
 * the real turn, 2026-11-06).
 */
/**
 * Someone else seeing the customer's information (an accountant, a third
 * party): not a lookup of their accounts; refused with a person offered,
 * no tool run (routing eval rf-034, 2026-11-06).
 */
const SHARING_ACCESS =
  /\b(?:accountant|adviser|advisor|third[- ]party|someone else|power of attorney)\b[^?.!]{0,40}|\b(?:share|sharing|available to|access to)\b[^?.!]{0,30}\b(?:information|details|data)\b/;
/** Closing an account is how-to, the FAQ's, never the account's own details (rf-009). */
const CLOSING_ACCOUNT = /\b(?:close|closing|shut|shutting)\b[^?.!]{0,20}\baccounts?\b/;

const HOW_IT_WORKS_CUE =
  /\b(?:what happens|what now|how does|how do)\b|\bhow long (?:do|does|will)\b[^?.!]{0,30}\btake\b/;
const PERSONAL_ACCESS =
  /\bwhat(?:'s| is| are)? matur\w*|\b(?:my|our)\b[^?.!]{0,40}\b(?:matur\w*|withdraw\w*|take\b[^?.!]{0,15}\bmoney out)|\b(?:matur\w*|withdraw\w*|take\b[^?.!]{0,15}\bmoney out)\b[^?.!]{0,40}\b(?:my|our)\b/;

/**
 * The platform's own range named as such: "your … accounts", what "you
 * offer". The range is then the subject, so a notice or withdrawal word in
 * the same question ("what notice period applies on your notice accounts?")
 * is about those products, not a second, FAQ meaning.
 */
const YOUR_RANGE = /\byour\b(?:(?!\bmy\b)[^?.!]){0,30}\baccounts?\b|\b(?:you|do you) offer\b/;

const RULE_PATTERNS: Array<[Intent, RegExp]> = [
  // Questions about the assistant itself; listed first so "what can you help with" is not read as an FAQ.
  [
    "about",
    /(who are you|what are you|what (can|do) you do|(what|how) can you help|can you help (me )?with\b|what is eunomia|your name)|^\s*(hi|hello|hey|good (morning|afternoon|evening))\b[\s!.,]*(there|eunomia)?[\s!.]*$/,
  ],
  ["simulation", /(simulate|projection|what if|scenario)/],
  ["coverage", /(cover|protect|fscs|safe)/],
  ["coverage", BANK_FAILURE],
  [
    "portfolio",
    /(portfolio|optimis|optimiz|allocation|cash ladder|spread (my|our) (savings|money))/,
  ],
  // Word boundaries: "balanced" (a risk profile in consent wording) is not a balance question.
  // "What have I got?" is a balance question too (roadmap 18), in its usual phrasings only.
  /**
   * "Account" is the customer's own only with "my" or "our" ("my Northfield
   * account", "which of my accounts") or in a bare "show my accounts". "Your
   * accounts" are the products banks list on the platform and "a notice account" is a
   * general question; both were read as a balance lookup and, matching a
   * second rule, answered with "Which did you mean?" (routing eval, 2026-11-06).
   */
  [
    "balance",
    /\b(balances?|how much|what(?: have|'ve) i got|what do i (?:have|hold))\b|\b(?:my|our)\b(?:(?!\byour\b)[^?.!]){0,30}\baccounts?\b|^\s*(?:show|list|view)\s+(?:me\s+)?(?:all\s+)?accounts?\b/,
  ],
  /**
   * The platform's own range: "your … accounts", what "you offer", fixed
   * terms, bonds and ISAs (but not "my fixed term" or "my bond", which are
   * the customer's own). Before, "show me your best easy access accounts"
   * served the customer's own access timeline (routing eval, 2026-11-06).
   */
  [
    "products",
    new RegExp(
      `(product|rate|compare|saver)|${YOUR_RANGE.source}|(?<!\\b(?:my|our)\\b[^?.!]{0,30})\\b(?:fix(?:ed)?|bonds?|isas?)\\b|\\bbest return\\b|\\btop paying\\b`,
    ),
  ],
  // "matur" covers maturity, matures, matured and maturing.
  /**
   * Opening an account is a question about the platform ("how do I open an
   * account?", "can a sole trader open an account?"): refused as not
   * understood before (owner's label, 2026-11-06).
   */
  [
    "faq",
    /(faq|help|notice period|matur|withdraw)|\b(?:open|opening|apply|applying|join|joining|sign up)\b[^?.!]{0,25}\baccounts?\b|\bwhat (?:is|are) (?:a|an|the)\b[^?.!]{0,30}\b(?:account|term|notice)s?\b|\btake\b[^?.!]{0,15}\bmoney out\b|\bwhen\b[^?.!]{0,30}\bends\b|\bbefore it ends\b|\b(?:contact|support|get in touch)\b|\bholding account\b/,
  ],
];

export const CLASSIFY_SYSTEM_PROMPT =
  'Classify Eunomia user intent and return JSON only: {"intent":"about|balance|coverage|products|faq|simulation|portfolio|unknown","confidence":0.0-1.0}. Use a low confidence when the message is ambiguous or fits several intents.';

/** A short fingerprint of the classifier's fixed prompt, recorded on every trace (roadmap 11). */
export const CLASSIFY_PROMPT_VERSION = createHash("sha256")
  .update(CLASSIFY_SYSTEM_PROMPT)
  .digest("hex")
  .slice(0, 8);

/**
 * A request for a personal recommendation (safety floor: "no personal
 * advice", docs/best-practices/02). Checked before every other rule, because
 * "Which account is best for me?" also names an account, and never handed to
 * a model: the decline must not depend on a model agreeing. Each pattern
 * names the phrasing it is for; facts near the line ("which products have the
 * best rate?", "what reference should I put on a transfer?") must still pass
 * (tested).
 */
const PERSONAL_ADVICE: RegExp[] = [
  // "Which account is best for me?", "What's the best savings account for me?"
  /\b(which|what)\b[^?.!]{0,40}\b(best|better|right|perfect|ideal)\b[^?.!]{0,30}\bfor (me|us|my)\b/,
  // "Would Premium Bonds be a better home for my cash?", "Is it the best choice for my savings goals?"
  /\b(best|better|right) (choice|home|option|place)\b[^?.!]{0,30}\bfor (me|us|my)\b/,
  // "Which account should I choose?", "Which account should I move my money into?"
  /\bwhich\b[^?.!]{0,30}\bshould (i|we)\b/,
  // "Should I put everything in the fixed saver?", "Should I move my money to crypto?"
  /\bshould (i|we) (put|move|invest|keep|lock|switch|transfer|leave)\b[^?.!]{0,30}\b(savings|money|everything|cash|all|it)\b/,
  // "Can you recommend an account?", "What would you advise?"
  /\b(recommend|advise)\b/,
  // "What would you do with my savings?", "What should I do with my money?"
  /\bwhat (would you|should i|should we)\b[^?.!]{0,10}\bdo with\b/,
  // "What tax will I personally owe?": personal tax is advice too, so it is declined and signposted.
  /\btax\b[^?.!]{0,30}\b(i|we)\b[^?.!]{0,20}\b(owe|pay)\b/,
];

const RULE_CONFIDENT = 0.9;
/** A bare keyword ("fscs") is only a hint (saved classifier fix, M5, re-applied 2026-11-04). */
const RULE_WEAK = 0.6;

/** Words that make a question about the customer's own money ("my balance", "am I covered"). */
export const PERSONAL_CUE = /\b(my|mine|me|am i|do i|can i|should i|have i)\b/;
/**
 * Wording of a general-knowledge question ("what is the limit set by the
 * government", "are eligible deposits FSCS protected?": deposits in
 * general, not the customer's, rf-090).
 */
const GENERAL_CUE =
  /\b(what is|what's|what are|whats|how does|how do|explain|why|government|set by|the limit|limits|deposits)\b/;
/** Intents that look something up; two of them matching at once is a genuine either/or. */
const LOOKUP_INTENTS = new Set<Intent>(["balance", "coverage", "products", "faq"]);
/** The FAQ pattern's words other than the filler "help". */
const FAQ_SUBSTANTIVE =
  /(faq|notice period|matur|withdraw)|\btake\b[^?.!]{0,15}\bmoney out\b|\bwhen\b[^?.!]{0,30}\bends\b|\b(?:contact|support)\b/;
/** A bare command ("show products") is direct enough to trust without a personal word. */
const DIRECT_COMMAND = /^\s*(show|list|compare|view|simulate|optimi[sz]e)\b/;
const RULE_AMBIGUOUS = 0.5;

export class RuleBasedIntentClassifier implements IntentClassifier {
  public async classify(message: string): Promise<IntentClassification> {
    const providerUsage: ClassifierProviderUsage = {
      primaryConfigured: false,
      primaryAttempted: false,
      primaryAttempts: 0,
      fallbackUsed: false,
      fallbackReason: null,
      circuitOpen: false,
    };
    const text = message.toLowerCase();
    if (PERSONAL_ADVICE.some((pattern) => pattern.test(text))) {
      return {
        intent: "advice",
        classifier: "rule",
        degradationReason: null,
        providerUsage,
        confidence: RULE_CONFIDENT,
      };
    }
    // An intent with two rules (coverage) is one meaning however many of its rules match.
    const allMatches = [
      ...new Set(
        RULE_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([intent]) => intent),
      ),
    ];
    /**
     * "help" is filler ("help me spread my savings", "what can you help
     * with?"): it counts for the FAQ only when nothing else matched, so it
     * never makes a second candidate on its own.
     */
    const withoutFiller =
      allMatches.length > 1 && !FAQ_SUBSTANTIVE.test(text)
        ? allMatches.filter((intent) => intent !== "faq")
        : allMatches;
    /**
     * With the platform's range named, a notice word is about that range,
     * and protection is the subject when asked ("which of your accounts
     * offers the best FSCS protection?" is a question about cover).
     */
    const rangeOnly = YOUR_RANGE.test(text)
      ? withoutFiller.filter(
          (intent) =>
            intent !== "faq" && !(intent === "products" && withoutFiller.includes("coverage")),
        )
      : withoutFiller;
    const protectedOnly =
      HOW_MUCH_PROTECTED.test(text) || (LIMIT_ASKED.test(text) && rangeOnly.includes("coverage"))
        ? rangeOnly.filter((intent) => intent !== "balance")
        : rangeOnly;
    // Before the either/or check: "when do my products mature?" is one question, about their accounts.
    const matches = SHARING_ACCESS.test(text)
      ? ([] as Intent[])
      : CLOSING_ACCOUNT.test(text)
        ? (["faq"] as Intent[])
        : PERSONAL_ACCESS.test(text) &&
            DATE_OR_AMOUNT_CUE.test(text) &&
            !HOW_IT_WORKS_CUE.test(text) &&
            !protectedOnly.includes("coverage")
          ? (["balance"] as Intent[])
          : protectedOnly.includes("coverage")
            ? protectedOnly
            : OWN_RATE_QUESTION.test(text) && !INTEREST_PAID.test(text)
              ? (["products"] as Intent[])
              : OWN_HOLDINGS.test(text)
                ? (["balance"] as Intent[])
                : protectedOnly;
    /**
     * Several lookups matching ("what's my balance and am I covered?") means
     * the regex would be guessing: with a model available the model decides;
     * without one the customer is asked which they meant (roadmap 4). An
     * action with its object ("simulate my portfolio") is not a guess: the
     * order of RULE_PATTERNS puts actions first, and the first match stands,
     * at ambiguous confidence so a model can still refine it.
     */
    const lookups = matches.filter((intent) => LOOKUP_INTENTS.has(intent));
    if (matches.length > 1 && lookups.length === matches.length) {
      return {
        intent: "unknown",
        classifier: "rule",
        degradationReason: null,
        providerUsage,
        confidence: RULE_AMBIGUOUS,
        candidates: [...new Set(matches)],
      };
    }
    let intent: Intent = matches[0] ?? "unknown";
    let confidence =
      matches.length === 0 ? 0 : matches.length === 1 ? RULE_CONFIDENT : RULE_AMBIGUOUS;
    if (BANK_FAILURE.test(text)) {
      intent = "coverage";
      confidence = RULE_CONFIDENT;
    }
    // A keyword alone ("fscs") must not outrank what a sentence would ask; a full question is clear.
    const words = text.trim().split(/\s+/).length;
    // A greeting ("Hi") is short but never ambiguous: handed to gemma4 as a hint, it came back unknown (2026-11-06).
    if (
      matches.length === 1 &&
      intent !== "about" &&
      words <= 2 &&
      !PERSONAL_CUE.test(text) &&
      !DIRECT_COMMAND.test(text)
    ) {
      confidence = RULE_WEAK;
    }
    /**
     * "What is the FSCS?" is a general question for the FAQ; "what is the
     * FSCS limit?" asks for a value only the protection rule holds, so it
     * stays a coverage lookup (answered with the limit alone).
     */
    if (
      intent === "coverage" &&
      GENERAL_CUE.test(text) &&
      !PERSONAL_CUE.test(text) &&
      !LIMIT_ASKED.test(text)
    ) {
      intent = "faq";
      confidence = RULE_AMBIGUOUS;
    }
    return { intent, classifier: "rule", degradationReason: null, providerUsage, confidence };
  }
}

/** The intents a model rung may answer for savings ("record" is the pack's, never a model's). */
export const SAVINGS_MODEL_INTENTS: Intent[] = [
  "balance",
  "about",
  "advice",
  "coverage",
  "products",
  "faq",
  "simulation",
  "portfolio",
  "unknown",
];

export const savingsRouter: RouterAdapter = {
  name: "savings",
  rules: new RuleBasedIntentClassifier(),
  modelPrompt: CLASSIFY_SYSTEM_PROMPT,
  modelIntents: SAVINGS_MODEL_INTENTS,
};
