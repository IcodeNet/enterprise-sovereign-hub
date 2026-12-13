/**
 * The goals feature hook (E01, PR 6 in
 * `docs/industrialisation/13-e01-extraction-plan.md`; issue #85): a savings
 * installation starts with the savings goal registered, and a pack that turns
 * goals on with nothing registered stops loudly instead of quietly dropping
 * goal commands, cues and facts. The council side (goals stay off) is in
 * `second-installation.test.ts`.
 *
 * Runs as the default installation, whose domain is savings (its pack turns
 * goals on).
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { domainPack, installationSettings } from "./domain-pack.js";
import {
  goalsFeature,
  goalsFeatureFor,
  NO_GOALS_FEATURE,
  registerGoalsFeature,
  type GoalsFeature,
} from "./goals-feature.js";

function appOptions(dir: string) {
  return {
    approvalStorePath: join(dir, "approvals.json"),
    challengeStorePath: join(dir, "challenges.json"),
    traceStorePath: join(dir, "traces.json"),
    policyAuditPath: join(dir, "policy-audit.jsonl"),
    logger: false,
  } as const;
}

/**
 * Runs `fn` with no goals feature registered, then puts the savings one back.
 * The hook has no "unregister" (a domain registers once, as it loads), so the
 * test clears it by registering null.
 */
async function withoutGoalsFeature(fn: () => Promise<void> | void): Promise<void> {
  const savings = goalsFeature();
  assert.ok(savings, "the savings goal is registered before the test clears it");
  registerGoalsFeature(null as unknown as GoalsFeature);
  try {
    await fn();
  } finally {
    registerGoalsFeature(savings);
  }
}

test("building the app for a savings installation leaves the goals feature registered and the goal routes on", async () => {
  assert.equal(installationSettings().domain, "savings");
  assert.equal(domainPack("savings").features.goals, true);
  await withTempDir("eunomia-goals-feature-", async (dir) => {
    const app = buildApp(appOptions(dir));
    try {
      assert.ok(goalsFeature(), "the savings goal code registered itself as the app loaded");
      const installation = (
        await app.inject({ method: "GET", url: "/v1/installation" })
      ).json() as {
        features: { goals: boolean };
      };
      assert.equal(installation.features.goals, true);
      const goalRoute = await app.inject({
        method: "GET",
        url: "/v1/goal",
        headers: { authorization: "Bearer demo-customer-001" },
      });
      assert.notEqual(goalRoute.statusCode, 404, "the goal routes are added");
    } finally {
      await app.close();
    }
  });
});

test("a savings installation whose pack turns goals on, with no goals feature registered, refuses to start", async () => {
  await withoutGoalsFeature(async () => {
    await withTempDir("eunomia-goals-feature-", async (dir) => {
      assert.throws(() => buildApp(appOptions(dir)), {
        message: "the domain pack turns goals on, but no goals feature is registered",
      });
    });
  });
});

test("goalsFeatureFor: off is null, on with nothing registered throws, no pack keeps the registered feature", async () => {
  const savings = goalsFeature();
  assert.equal(goalsFeatureFor(false), null, "goals off: no feature, whatever is registered");
  assert.equal(goalsFeatureFor(true), savings);
  assert.equal(goalsFeatureFor(undefined), savings);
  await withoutGoalsFeature(() => {
    assert.throws(() => goalsFeatureFor(true), { message: NO_GOALS_FEATURE });
    assert.equal(goalsFeatureFor(false), null);
    assert.equal(goalsFeatureFor(undefined), null, "no pack given: nothing to insist on");
  });
});

test("a chat turn in a goals-on installation with no goals feature registered answers 500 instead of quietly skipping the goal handling", async () => {
  await withTempDir("eunomia-goals-feature-", async (dir) => {
    const app = buildApp(appOptions(dir));
    try {
      await withoutGoalsFeature(async () => {
        const turn = await app.inject({
          method: "POST",
          url: "/v1/chat",
          headers: { authorization: "Bearer demo-customer-001" },
          payload: { message: "My goal has changed" },
        });
        assert.equal(turn.statusCode, 500, turn.body);
      });
      const restored = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001" },
        payload: { message: "My goal has changed" },
      });
      assert.equal((restored.json() as { intent: string }).intent, "goal");
    } finally {
      await app.close();
    }
  });
});
