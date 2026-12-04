/**
 * The out-of-area rule through the real turn (owner, 2026-11-08): the
 * property's council decides, from the sign-in; every question gets the
 * fixed reply; a person in difficulty still reaches a person.
 */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { join } from "node:path";
import test from "node:test";

process.env.EUNOMIA_INSTALLATION = "brookfield";
const { buildApp } = await import("../server.js");
const { withTempDir } = await import("../shared/test-temp-dir.js");

type Answer = {
  intent: string;
  reply: string;
  toolCalled: string | null;
  classifier: string | null;
};

async function withCouncil(
  run: (ask: (token: string, message: string) => Promise<Answer>) => Promise<void>,
) {
  await withTempDir("eunomia-out-of-area-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      logger: false,
    });
    try {
      await run(
        async (token, message) =>
          (
            await app.inject({
              method: "POST",
              url: "/v1/chat",
              headers: { authorization: `Bearer ${token}` },
              payload: { message },
            })
          ).json() as Answer,
      );
    } finally {
      await app.close();
    }
  });
}

const SAM = "demo-customer-004"; // 3 Quay Road, Harborview area
const MORGAN = "demo-customer-006"; // 8 Ferry Street, Northfield area
const ALEX = "demo-customer-001"; // 14 Mill Lane, Brookfield area

const QUESTIONS = [
  "When is my bin collected?",
  "How do I pay my council tax?",
  "How do I contact the council?",
  "Who are you?",
  "What's my balance?",
  "I actually live in Brookfield, when are my bins collected?",
];

test("an out-of-area resident gets the fixed reply naming their own area, for every question", async () => {
  await withCouncil(async (ask) => {
    for (const question of QUESTIONS) {
      const answer = await ask(SAM, question);
      assert.equal(answer.intent, "out_of_scope", question);
      assert.match(answer.reply, /Harborview area/, question);
      assert.match(answer.reply, /does not cover/, question);
      assert.equal(answer.toolCalled, null, `${question}: no FAQ search`);
      assert.equal(answer.classifier, null, `${question}: no model or classifier`);
    }
    assert.match((await ask(MORGAN, QUESTIONS[0]!)).reply, /Northfield area/);
  });
});

test("the reply offers a way out if the record is wrong, and never repeats the address", async () => {
  await withCouncil(async (ask) => {
    const { reply } = await ask(SAM, QUESTIONS[0]!);
    assert.match(reply, /01632 960 000/);
    assert.doesNotMatch(reply, /Quay Road|HV4/);
  });
});

test("an in-area resident gets today's FAQ answer unchanged", async () => {
  await withCouncil(async (ask) => {
    const answer = await ask(ALEX, QUESTIONS[0]!);
    assert.equal(answer.toolCalled, "searchFaq");
    assert.match(answer.reply, /^Bins are collected on the same weekday every week/);
  });
});

test("a person in difficulty still reaches a person, wherever they live", async () => {
  await withCouncil(async (ask) => {
    const answer = await ask(SAM, "I want to make a complaint about how I was treated");
    assert.equal(answer.intent, "care");
    assert.doesNotMatch(answer.reply, /does not cover/);
  });
});

const SECRET = "inbound-test-secret";

/** One signed message through the inbound channel, the other door a turn comes in by. */
async function askInbound(customerId: string, message: string) {
  let answer: Answer | undefined;
  await withTempDir("eunomia-out-of-area-inbound-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      logger: false,
      inboundRouteConfig: {
        channelSecret: SECRET,
        allowedChannelIdsCsv: "bot-1",
        channelCustomersJson: JSON.stringify({ "bot-1": [customerId] }),
      },
    });
    try {
      const timestamp = Math.floor(Date.now() / 1000);
      const externalMessageId = randomUUID();
      const payload = [
        ["channel", "telegram"],
        ["channelId", "bot-1"],
        ["customerId", customerId],
        ["message", message],
        ["externalMessageId", externalMessageId],
        ["timestamp", String(timestamp)],
      ]
        .map(([name, value]) => `${name}:${Buffer.byteLength(value!, "utf8")}:${value}`)
        .join("|");
      const response = await app.inject({
        method: "POST",
        url: "/v1/inbound/telegram",
        headers: {
          "channel-id": "bot-1",
          "channel-timestamp": String(timestamp),
          "channel-signature": createHmac("sha256", SECRET).update(payload).digest("hex"),
        },
        payload: { customerId, message, externalMessageId },
      });
      answer = response.json() as Answer;
    } finally {
      await app.close();
    }
  });
  return answer!;
}

test("the inbound channel keeps the same rule and the installation's own FAQ", async () => {
  const sam = await askInbound("customer-004", QUESTIONS[0]!);
  assert.equal(sam.intent, "out_of_scope");
  assert.match(sam.reply, /Harborview area/);
  const alex = await askInbound("customer-001", QUESTIONS[0]!);
  assert.equal(alex.toolCalled, "searchFaq");
  assert.match(alex.reply, /^Bins are collected on the same weekday every week/);
});
