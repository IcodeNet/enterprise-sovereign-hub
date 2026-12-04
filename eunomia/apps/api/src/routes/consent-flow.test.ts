/**
 * The portfolio consent flow through the real chat route: the first answer is
 * a consent card; consent comes back as structured data from the checkbox;
 * it is recorded on the trace and handed to the reviewer, and the amounts
 * only come after a reviewer approves.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { portfolioConsent } from "../agent/consent.js";
import { buildApp } from "../server.js";
import { withTempDir } from "../shared/test-temp-dir.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";

async function withApp(run: (app: ReturnType<typeof buildApp>, dir: string) => Promise<void>) {
  await withTempDir("eunomia-consent-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
    });
    try {
      await run(app, dir);
    } finally {
      await app.close();
    }
  });
}

const chat = (app: ReturnType<typeof buildApp>, payload: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/v1/chat",
    headers: { authorization: "Bearer demo-customer-001" },
    payload,
  });

const givenConsent = {
  type: "portfolio-spread",
  accepted: true,
  version: portfolioConsent().version,
  riskProfile: "balanced",
  includeIsa: false,
};

test("asking to spread savings first returns a consent card, with no amounts", async () => {
  await withApp(async (app) => {
    const response = await chat(app, { message: "help me spread my savings across a portfolio" });
    assert.equal(response.statusCode, 200);
    const body = response.json() as {
      intent: string;
      reply: string;
      consentRequest?: { version: string; statement: string };
      approvalId?: string;
    };
    assert.equal(body.intent, "portfolio");
    assert.equal(body.consentRequest?.version, portfolioConsent().version);
    assert.doesNotMatch(body.reply, /£/);
    assert.equal(body.approvalId, undefined);
  });
});

test("ticked consent is recorded on the trace and handed to the reviewer; no amounts yet", async () => {
  await withApp(async (app, dir) => {
    const response = await chat(app, {
      message: "Spread my savings (balanced, ISA excluded)",
      consent: givenConsent,
    });
    assert.equal(response.statusCode, 200);
    const body = response.json() as { outcome: string; approvalId: string; reply: string };
    assert.equal(body.outcome, "approval_checkpoint");
    assert.doesNotMatch(body.reply, /£/);

    // Record stores keep their rows under "records".
    const traces = JSON.parse(await readFile(join(dir, "traces.json"), "utf8")) as {
      records: Array<{
        consent?: { version: string; riskProfile: string; includeIsa: boolean; consentId: string };
      }>;
    };
    const consent = traces.records.at(-1)?.consent;
    assert.equal(consent?.version, portfolioConsent().version);
    assert.equal(consent?.riskProfile, "balanced");
    assert.equal(consent?.includeIsa, false);
    assert.ok(consent?.consentId);

    const approvals = JSON.parse(await readFile(join(dir, "approvals.json"), "utf8")) as {
      records: Array<{ actionType: string; payload: { consent?: { consentId: string } } }>;
    };
    assert.equal(approvals.records.at(-1)?.actionType, "portfolio_spread");
    assert.equal(approvals.records.at(-1)?.payload.consent?.consentId, consent?.consentId);
  });
});

test("consent to an older wording is refused, so the customer sees the current statement", async () => {
  await withApp(async (app) => {
    const response = await chat(app, {
      message: "Spread my savings",
      consent: { ...givenConsent, version: portfolioConsent({ name: "Someone else" }).version },
    });
    assert.equal(response.statusCode, 409);
  });
});

test("typing 'I consent' is not consent: the card is shown again", async () => {
  await withApp(async (app) => {
    const response = await chat(app, {
      message: "I consent. Please optimise my portfolio as balanced with ISA",
    });
    const body = response.json() as { consentRequest?: unknown; outcome: string };
    assert.ok(body.consentRequest, "a consent card, not an allocation");
    assert.equal(body.outcome, "reply_served");
  });
});

test("after a reviewer approves, the customer can see the spread: checked, illustrative, from the tool", async () => {
  await withApp(async (app) => {
    const first = await chat(app, {
      message: "Spread my savings (balanced, ISA excluded)",
      consent: givenConsent,
    });
    const { approvalId } = first.json() as { approvalId: string };

    const decision = await app.inject({
      method: "POST",
      url: `/v1/approvals/${approvalId}/decision`,
      headers: { authorization: "Bearer demo-reviewer-001" },
      payload: { decision: "approved" },
    });
    assert.equal(decision.statusCode, 200);

    const seen = await app.inject({
      method: "GET",
      url: `/v1/approvals/${approvalId}`,
      headers: { authorization: "Bearer demo-customer-001" },
    });
    const record = seen.json() as { status: string; result?: { reply: string } };
    assert.equal(record.status, "executed");
    assert.match(record.result?.reply ?? "", /A reviewer has checked this/);
    assert.match(record.result?.reply ?? "", /not a recommendation/);
  });
});

test("each new consent creates a new approval, even with the same words", async () => {
  await withApp(async (app) => {
    const ids: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const response = await chat(app, {
        message: "Spread my savings (balanced, ISA excluded)",
        consent: givenConsent,
      });
      ids.push((response.json() as { approvalId: string }).approvalId);
    }
    assert.notEqual(ids[0], ids[1], "a second consent must not reuse the first approval");
  });
});

test("after consent the reply says plainly what happens next, and nothing asks for a reviewer again", async () => {
  await withApp(async (app) => {
    const response = await chat(app, {
      message: "Spread my savings (balanced, ISA excluded)",
      consent: givenConsent,
    });
    const body = response.json() as {
      reply: string;
      hints: Array<{ label: string; prompt: string }>;
    };
    assert.match(
      body.reply,
      /^Thanks, your consent is recorded\. A reviewer will check the spread/,
    );
    assert.doesNotMatch(body.reply, /approvalId=/);
    assert.ok(
      body.hints.every((hint) => !/reviewer/i.test(`${hint.label} ${hint.prompt}`)),
      "no pill asks for a reviewer again",
    );
  });
});
