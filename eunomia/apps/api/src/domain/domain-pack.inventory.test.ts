/**
 * Pins today's domain rules (E04, policy engine, issue #5): which intents each
 * domain pack (domains/<domain>/pack.json) lets run, where an intent outside
 * the pack goes, and the record and write tools each pack names. This test
 * documents the rules; it does not change them.
 *
 * The full inventory is in docs/industrialisation/14-e04-policy-inventory.md.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { ALL_INTENTS } from "../agent/test-intents.js";
import { evaluateIntentPolicy } from "../agent/action-policy.js";
import type { Intent } from "../agent/intent-classifier.js";
import { domainPack, intentInDomain } from "./domain-pack.js";
import { recordTools } from "./records.js";
import { writeSpecs } from "./writes.js";

/** What intentInDomain returns for each intent: null means "runs as itself". */
const TODAY: Record<"savings" | "councils", Record<Intent, Intent | null>> = {
  savings: {
    about: null,
    advice: null,
    balance: null,
    coverage: null,
    products: null,
    faq: null,
    simulation: null,
    portfolio: null,
    // Savings has no fallback, so an intent outside the pack becomes "unknown", which the policy denies.
    record: "unknown",
    write: null,
    unknown: null,
  },
  councils: {
    about: null,
    advice: null,
    // Councils send anything outside the pack, and anything not understood, to the FAQ.
    balance: "faq",
    coverage: "faq",
    products: "faq",
    faq: null,
    simulation: "faq",
    portfolio: "faq",
    record: null,
    write: null,
    unknown: "faq",
  },
};

for (const [domain, rows] of Object.entries(TODAY) as Array<
  [keyof typeof TODAY, Record<Intent, Intent | null>]
>) {
  test(`domain rules today: ${domain}`, () => {
    const pack = domainPack(domain);
    for (const intent of ALL_INTENTS) {
      assert.equal(intentInDomain(intent, pack), rows[intent], `${domain}: ${intent}`);
    }
  });
}

test("domain rules today: the record and write tools each pack names", () => {
  const savings = domainPack("savings");
  const councils = domainPack("councils");
  assert.deepEqual(Object.keys(recordTools(savings)), []);
  assert.deepEqual(Object.keys(writeSpecs(savings)), ["giveNotice"]);
  assert.deepEqual(Object.keys(recordTools(councils)), ["getCouncilTaxBalance", "getBinDay"]);
  assert.deepEqual(Object.keys(writeSpecs(councils)), ["reportMissedBin"]);
});

test("domain rules today: the goals switch and the platform data reads each pack allows", () => {
  /**
   * features.goals switches the savings goal (its card, suggestions and
   * commands) on or off for a whole domain; dataReads names what a platform's
   * own system may send in place of the sample data.
   */
  const savings = domainPack("savings");
  const councils = domainPack("councils");
  assert.equal(savings.features.goals, true);
  assert.equal(councils.features.goals, false);
  assert.deepEqual(savings.dataReads?.reads, ["listAccounts", "listProducts"]);
  assert.deepEqual(councils.dataReads?.reads, ["listRecentCollections"]);
});

test("domain rules: every pack lists only intents the policy knows (gap G4, closed)", () => {
  /**
   * Gap G4 in the inventory doc, now closed: the savings pack used to list
   * "goal", which no classifier returns and no policy rule covers; nothing
   * checked a pack's list when it loaded. "goal" was dead (savings goal
   * commands are answered by the goals feature before any domain or policy
   * step, and features.goals is their switch) and has been removed. A pack's
   * intents are now checked as it loads (pack-shape.ts), so an unknown one
   * stops the server from starting; pack-shape.test.ts covers each error.
   */
  for (const domain of ["savings", "councils"] as const) {
    const pack = domainPack(domain);
    const unknownToPolicy = pack.intents.filter((intent) => !ALL_INTENTS.includes(intent));
    assert.deepEqual(unknownToPolicy, [], domain);
  }
});

test("deny by default: every intent a domain sends elsewhere ends allowed only as faq, or denied", () => {
  for (const domain of ["savings", "councils"] as const) {
    const pack = domainPack(domain);
    for (const intent of ALL_INTENTS) {
      const routed = intentInDomain(intent, pack);
      if (routed === null) continue;
      const decision = evaluateIntentPolicy(routed);
      assert.equal(
        decision.allowed,
        routed === "faq",
        `${domain}: ${intent} → ${routed} is ${decision.allowed ? "allowed" : "denied"}`,
      );
    }
  }
});
