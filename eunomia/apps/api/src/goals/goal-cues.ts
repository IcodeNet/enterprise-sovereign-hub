/**
 * Implicit goals (owner decision 2026-11-04): when a customer mentions what
 * they are saving for, Eunomia only suggests noting it ("It sounds like
 * you're saving for a home. Shall I note that as your goal?"). Nothing is
 * saved until the customer says yes on the goal card and saves it there.
 *
 * Patterns, not a model, as for care signals: each match names its cue for
 * the trace, and a miss is a dataset row to add. A question about someone
 * else's goal, or a negated one ("not saving for a house"), is not a cue.
 */
import type { GoalPurpose } from "./goal-store.js";

export interface GoalCue {
  purpose: Exclude<GoalPurpose, "other">;
  /** The words that matched. */
  cue: string;
}

const SAVING_FOR = String.raw`(?:sav(?:e|ing) (?:up )?(?:for|towards)|put(?:ting)? (?:money )?(?:aside|away) for|build(?:ing)? up)`;

const RULES: Array<{ purpose: GoalCue["purpose"]; pattern: RegExp }> = [
  {
    purpose: "house_deposit",
    pattern: new RegExp(
      String.raw`\b(${SAVING_FOR} (?:a |our |my |the )?(?:first )?(?:house|home|flat|property|deposit|mortgage)|(?:buy|buying) (?:a |our |my )?(?:first )?(?:house|home|flat|property)|first[- ]time buyer)\b`,
    ),
  },
  {
    purpose: "emergency_fund",
    pattern: new RegExp(
      String.raw`\b(${SAVING_FOR} (?:a |an |my )?(?:rainy[- ]day|emergenc(?:y|ies))(?: fund| pot)?|(?:rainy[- ]day|emergency) (?:fund|pot|savings)|safety net)\b`,
    ),
  },
  {
    purpose: "big_purchase",
    pattern: new RegExp(
      String.raw`\b(${SAVING_FOR} (?:a |an |our |my |the )?(?:new )?(?:car|wedding|holiday|kitchen|extension|renovation|university|uni fees))\b`,
    ),
  },
];

/** Someone else's goal, or a goal the customer says they do not have. */
const NOT_MINE =
  /\b(not|never|no longer|isn'?t|aren'?t|my (?:son|daughter|friend|partner|sister|brother)(?:'s)?)\b[^.?!]{0,30}$/;

export function detectGoalCue(message: string): GoalCue | null {
  const text = message.toLowerCase().replace(/\s+/g, " ");
  for (const rule of RULES) {
    const match = rule.pattern.exec(text);
    if (!match) continue;
    if (NOT_MINE.test(text.slice(0, match.index))) continue;
    return { purpose: rule.purpose, cue: match[0] };
  }
  return null;
}

const SUGGESTED: Record<GoalCue["purpose"], string> = {
  house_deposit: "saving for a home",
  emergency_fund: "building a rainy-day fund",
  big_purchase: "saving for something big",
};

/** The owner's approved wording (2026-11-04), one sentence per purpose. */
export function goalSuggestionSentence(purpose: GoalCue["purpose"]): string {
  return `It sounds like you're ${SUGGESTED[purpose]}. Shall I note that as your goal?`;
}

/** "My goal has changed" or "forget my goal": the customer asking to change or remove their goal. */
export type GoalCommand = "change" | "remove";

const COMMANDS: Array<{ command: GoalCommand; pattern: RegExp }> = [
  {
    command: "remove",
    pattern:
      /\b((?:forget|remove|delete|clear|drop|withdraw|cancel) (?:my|the|our) (?:savings )?goal|(?:i|we) (?:don'?t|do not|no longer) have a (?:savings )?goal)\b/,
  },
  {
    command: "change",
    pattern:
      /\b(my (?:savings )?goal (?:has )?changed|(?:change|update|edit|amend) (?:my|our) (?:savings )?goal|(?:new|different) (?:savings )?goal|set (?:a|my) (?:savings )?goal)\b/,
  },
];

export function detectGoalCommand(message: string): GoalCommand | null {
  const text = message.toLowerCase().replace(/\s+/g, " ");
  return COMMANDS.find((rule) => rule.pattern.test(text))?.command ?? null;
}

/**
 * The reply to a goal command. Chat text never changes the goal by itself:
 * the card opens for a change, and a removal waits for the customer's click
 * on "Yes, remove it", as consent waits for a ticked box.
 */
export function goalCommandReply(command: GoalCommand, hasGoal: boolean): string {
  if (command === "change") {
    return hasGoal
      ? "Here's your goal. Change anything that's different and press Save."
      : "You don't have a goal saved yet. Tell me what you're saving for on the goal card and press Save.";
  }
  return hasGoal
    ? "Shall I remove your goal? Please confirm on the goal card."
    : "You don't have a goal saved, so there's nothing to remove.";
}
