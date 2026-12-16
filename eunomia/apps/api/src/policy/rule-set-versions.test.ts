/**
 * The rule-set fingerprints (E04, issue #5; doc 14, section 5, item 2): the
 * same tables always give the same values, today's values are pinned, and a
 * change to one table changes that rule set's fingerprint and no other.
 * Offline: no model, no database.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { turnVersions } from "../trace/versions.js";
import { policyStudioView } from "./policy-studio-view.js";
import {
  FINGERPRINTED_RULE_SETS,
  ruleSetFingerprints,
  ruleSetsVersion,
  type RuleSetTables,
} from "./rule-set-versions.js";

const SAVINGS = { EUNOMIA_INSTALLATION: "eunomia" };
const COUNCIL = { EUNOMIA_INSTALLATION: "brookfield" };

/** The Studio's tables without the fingerprints made from them. */
function tables(env: NodeJS.ProcessEnv): RuleSetTables {
  const { ruleSetFingerprints: _made, ...rest } = policyStudioView({ env });
  return rest;
}

/**
 * Today's fingerprints (16 December 2026: R3 changed when `settings.view` was added). A change here means a rule table
 * changed: check doc 14's tables still say what the code does, then update
 * these values in the same PR.
 */
const TODAY_SAVINGS = {
  R1: "d81ac5ff6503",
  R2: "47717bd13e1d",
  R3: "fa2c4f0d70a3",
  R5: "a66028247a64",
  R7: "bf409a1870d6",
  R8: "4f7e14d69ced",
};

test("today's fingerprints, pinned: the savings installation, and a council's own pack (R5)", () => {
  assert.deepEqual(policyStudioView({ env: SAVINGS }).ruleSetFingerprints, TODAY_SAVINGS);
  // Only the domain pack differs between a savings and a council installation.
  assert.deepEqual(policyStudioView({ env: COUNCIL }).ruleSetFingerprints, {
    ...TODAY_SAVINGS,
    R5: "e293594c880b",
  });
});

test("the same tables give the same fingerprints, however their objects were built", () => {
  const first = tables(SAVINGS);
  assert.deepEqual(ruleSetFingerprints(first), ruleSetFingerprints(tables(SAVINGS)));
  // The same R7 table with its keys in another order is the same rules.
  const { offerMinutes, unansweredSendSeconds, retryHours } = first.r7CardTimeLimits;
  const reordered = {
    ...first,
    r7CardTimeLimits: { retryHours, unansweredSendSeconds, offerMinutes },
  };
  assert.deepEqual(ruleSetFingerprints(reordered), ruleSetFingerprints(first));
  for (const id of FINGERPRINTED_RULE_SETS) {
    assert.match(ruleSetFingerprints(first)[id], /^[0-9a-f]{12}$/);
  }
});

test("changing one table changes exactly that rule set's fingerprint", () => {
  const base = tables(SAVINGS);
  const before = ruleSetFingerprints(base);
  const [first, ...rest] = base.r1IntentPolicy.rows;
  const changes: Record<(typeof FINGERPRINTED_RULE_SETS)[number], RuleSetTables> = {
    R1: { ...base, r1IntentPolicy: { rows: [{ ...first, allowed: !first.allowed }, ...rest] } },
    R2: {
      ...base,
      r2ToolAuthority: { ...base.r2ToolAuthority, rows: base.r2ToolAuthority.rows.slice(1) },
    },
    R3: {
      ...base,
      r3Roles: { ...base.r3Roles, records: { ...base.r3Roles.records, customerSeesOthers: true } },
    },
    R5: {
      ...base,
      r5DomainPack: { ...base.r5DomainPack, intents: base.r5DomainPack.intents.slice(1) },
    },
    R7: { ...base, r7CardTimeLimits: { ...base.r7CardTimeLimits, offerMinutes: 20 } },
    R8: { ...base, r8PlatformKeys: { ...base.r8PlatformKeys, limitPerMinute: 120 } },
  };
  for (const id of FINGERPRINTED_RULE_SETS) {
    const after = ruleSetFingerprints(changes[id]);
    for (const other of FINGERPRINTED_RULE_SETS) {
      if (other === id) assert.notEqual(after[other], before[other], `${id} changed`);
      else assert.equal(after[other], before[other], `${other} unchanged when ${id} changes`);
    }
  }
  // Reordering rules is a change: the order a table is read in can matter.
  const reversed = {
    ...base,
    r1IntentPolicy: { rows: [...base.r1IntentPolicy.rows].reverse() },
  };
  assert.notEqual(ruleSetFingerprints(reversed).R1, before.R1);
});

test("R8 leaves out where the server runs: the public route list and why the limit has its value", () => {
  const base = tables(SAVINGS);
  const served = {
    ...base,
    r8PlatformKeys: {
      ...base.r8PlatformKeys,
      routes: [{ route: "POST /public/v1/conversations", scope: "runtime" as const }],
      limitFrom: "setting" as const,
    },
  };
  assert.equal(ruleSetFingerprints(served).R8, ruleSetFingerprints(base).R8);
});

test("each turn's versions record the same fingerprints the Studio shows, in one line", () => {
  const fingerprints = policyStudioView({ env: SAVINGS }).ruleSetFingerprints;
  assert.equal(turnVersions(SAVINGS).ruleSets, ruleSetsVersion(fingerprints));
  assert.equal(
    ruleSetsVersion(fingerprints),
    "R1 d81ac5ff6503, R2 47717bd13e1d, R3 fa2c4f0d70a3, R5 a66028247a64, R7 bf409a1870d6, R8 4f7e14d69ced",
  );
  // A council installation records its own pack's fingerprint.
  assert.match(turnVersions(COUNCIL).ruleSets, /R5 e293594c880b/);
});
