import type { Intent } from "./intent-classifier.js";

/**
 * Every intent, for tests that walk them all (E04 policy inventory tests).
 * Kept as an object with one key per intent, so the compiler refuses this
 * file when an intent is added to the Intent type and not here: a new intent
 * cannot be skipped by those tests without anyone noticing.
 */
const EVERY_INTENT: Record<Intent, true> = {
  about: true,
  advice: true,
  balance: true,
  coverage: true,
  products: true,
  faq: true,
  simulation: true,
  portfolio: true,
  record: true,
  write: true,
  unknown: true,
};

export const ALL_INTENTS = Object.keys(EVERY_INTENT) as Intent[];
