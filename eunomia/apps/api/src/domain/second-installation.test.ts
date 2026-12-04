/**
 * M8, a second installation (roadmap 15, owner 2026-11-06: councils first):
 * a fictional council set up from its folder alone, clients/brookfield and
 * domains/councils, with no core code of its own. Run as that installation,
 * it answers residents from its own FAQ in its own words, publishes its own
 * phone number, and never runs a savings tool.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

process.env.EUNOMIA_INSTALLATION = "brookfield";
const { buildApp } = await import("../server.js");
const { withTempDir } = await import("../shared/test-temp-dir.js");

const SAVINGS_TOOLS = [
  "getAccountDetails",
  "getFscsCoverage",
  "getAvailableProducts",
  "compareProducts",
];

test("Brookfield answers from its own FAQ in its own words, and no savings tool ever runs", async () => {
  await withTempDir("eunomia-brookfield-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      logger: false,
    });
    const ask = async (message: string) =>
      (
        await app.inject({
          method: "POST",
          url: "/v1/chat",
          headers: { authorization: "Bearer demo-customer-001" },
          payload: { message },
        })
      ).json() as { intent: string; reply: string; toolCalled: string | null };
    try {
      const about = await ask("Who are you?");
      assert.match(
        about.reply,
        /^I'm Eunomia, the residents' assistant for Brookfield District Council/,
      );
      assert.doesNotMatch(about.reply, /balance|savings|FSCS/i);

      const bins = await ask("When is my bin collected?");
      assert.match(bins.reply, /^Bins are collected on the same weekday every week/);
      // Its own published number is allowed through the output guard; any other still is not.
      const tax = await ask("How do I pay my council tax?");
      assert.match(tax.reply, /01632 960 000/);

      // What the web app is told: Brookfield's branding over the councils defaults, no goals.
      const installation = (
        await app.inject({ method: "GET", url: "/v1/installation" })
      ).json() as {
        domain: string;
        branding: { platformName: string; eyebrow: string; starterQuestions: string[] };
        features: { goals: boolean };
        logo: { shapes: unknown[] } | null;
        locale: { language: string; currency: string; timeZone: string };
      };
      assert.equal(installation.domain, "councils");
      assert.equal(installation.branding.platformName, "Brookfield District Council");
      assert.equal(installation.branding.eyebrow, "Residents' assistant");
      assert.equal(installation.features.goals, false);
      assert.deepEqual(installation.locale, {
        language: "en-GB",
        currency: "GBP",
        timeZone: "Europe/London",
      });
      assert.equal(installation.logo?.shapes.length, 5, "Brookfield's own mark, not Eunomia's");
      const goalRoute = await app.inject({
        method: "GET",
        url: "/v1/goal",
        headers: { authorization: "Bearer demo-customer-001" },
      });
      assert.equal(goalRoute.statusCode, 404);
      const goalWords = await ask("my goal has changed");
      assert.notEqual(goalWords.intent, "goal");

      for (const question of [
        "What's my balance?",
        "Am I covered by the FSCS?",
        "What savings products are available?",
      ]) {
        const turn = await ask(question);
        assert.ok(
          !SAVINGS_TOOLS.includes(turn.toolCalled ?? ""),
          `${question}: ${turn.toolCalled}`,
        );
        assert.doesNotMatch(turn.reply, /£\d/, question);
      }
    } finally {
      await app.close();
    }
  });
});
