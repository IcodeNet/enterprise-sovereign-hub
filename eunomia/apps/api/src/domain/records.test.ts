/**
 * Record lookups (docs/platform-tools.md): a resident's own council tax
 * balance from the council's system, through the real turn. The customer is
 * the sign-in's, whatever the message says; a field the pack does not name
 * never reaches the reply; a failure fails closed; a tool the platform has
 * not connected is never offered.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import type { DomainPack } from "./domain-pack.js";

process.env.EUNOMIA_INSTALLATION = "brookfield";
const { buildApp } = await import("../server.js");
const { withTempDir } = await import("../shared/test-temp-dir.js");
const { domainPack } = await import("./domain-pack.js");
const { recordOutputSchema, recordReply, recordSpecErrors, recordToolFor, recordTools } =
  await import("./records.js");

type RecordSource = import("./records.js").RecordSource;
type Answer = {
  intent: string;
  reply: string;
  toolCalled: string | null;
  toolResult: { rows: Array<{ label: string; value: string }> } | null;
};

const councils = domainPack("councils");
const balanceSpec = recordTools(councils).getCouncilTaxBalance!;
const alwaysBound = () => true;
const ALEX = "demo-customer-001"; // signs in as customer-001, 14 Mill Lane, Brookfield area

const ANSWER = {
  band: "C",
  balance: { currency: "GBP", minorUnits: 84_250 },
  nextInstalmentAmount: { currency: "GBP", minorUnits: 16_850 },
  nextInstalmentDate: "2026-12-01",
};

async function withCouncil(
  records: RecordSource | undefined,
  run: (ask: (message: string) => Promise<Answer>) => Promise<void>,
) {
  await withTempDir("eunomia-records-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      logger: false,
      ...(records ? { chatTurnDeps: { records } } : {}),
    });
    try {
      await run(
        async (message) =>
          (
            await app.inject({
              method: "POST",
              url: "/v1/chat",
              headers: { authorization: `Bearer ${ALEX}` },
              payload: { message },
            })
          ).json() as Answer,
      );
    } finally {
      await app.close();
    }
  });
}

function fakeCouncil(answer: (customerId: string) => unknown) {
  const calls: string[] = [];
  const source: RecordSource = {
    bound: (tool) => tool === "getCouncilTaxBalance",
    read: async (_tool, customerId) => {
      calls.push(customerId);
      return { data: answer(customerId), origin: "records.brookfield.example" };
    },
  };
  return { source, calls };
}

test("the councils pack's record tools pass their own check", () => {
  assert.deepEqual(recordSpecErrors(councils), []);
});

test("a broken record spec is named, field by field", () => {
  const broken = {
    ...councils,
    records: {
      Bad: {
        title: "",
        source: "x",
        match: ["("],
        fields: { amount: { type: "currency", label: "" } },
        reply: [{ text: "You owe {total}." }],
      },
    },
  } as unknown as DomainPack;
  const errors = recordSpecErrors(broken).join("\n");
  assert.match(errors, /Bad: not a tool name/);
  assert.match(errors, /needs a title and a source/);
  assert.match(errors, /is not a regular expression/);
  assert.match(errors, /unknown type currency/);
  assert.match(errors, /amount: needs a label/);
  assert.match(errors, /\{total\}, which is not one of its fields/);
});

test("balance questions match the record; the FAQ's council tax questions do not", () => {
  for (const q of [
    "What's my council tax balance?",
    "How much council tax do I owe?",
    "how much is left to pay on my council tax",
    "When is my next council tax payment?",
  ]) {
    assert.equal(recordToolFor(q, councils, alwaysBound), "getCouncilTaxBalance", q);
  }
  for (const q of [
    "How do I pay my council tax?",
    "What ways are there to pay council tax?",
    "I've missed a council tax payment, what happens now?",
    "I live on my own, can I pay less council tax?",
    "What's my savings balance?",
  ]) {
    assert.equal(recordToolFor(q, councils, alwaysBound), null, q);
  }
  assert.equal(
    recordToolFor("What's my council tax balance?", councils, () => false),
    null,
  );
});

test("bin day questions match getBinDay; missed or reported collections stay with the FAQ", () => {
  for (const q of [
    "Which day are my bins collected?",
    "When is my bin collected?",
    "when is my next recycling collection",
    "what is my bin day",
  ]) {
    assert.equal(recordToolFor(q, councils, alwaysBound), "getBinDay", q);
  }
  for (const q of [
    "My bin wasn't emptied this week, how do I report it?",
    "How do I report a missed bin collection?",
    "When should I report a missed bin collection?",
    "Can I put plastic bottles in the recycling?",
    "What can I put in my recycling bin?",
  ]) {
    assert.equal(recordToolFor(q, councils, alwaysBound), null, q);
  }
});

test("only the fields the pack names survive the check", () => {
  const checked = recordOutputSchema(balanceSpec).parse({
    ...ANSWER,
    nationalInsurance: "QQ123456C",
  });
  assert.equal("nationalInsurance" in checked, false);
  assert.equal(recordOutputSchema(balanceSpec).safeParse({ band: "C" }).success, false);
  assert.equal(
    recordOutputSchema(balanceSpec).safeParse({ ...ANSWER, balance: "£842.50" }).success,
    false,
  );
});

test("a part naming a field the answer lacks is left out", () => {
  const result = recordReply({
    tool: "getCouncilTaxBalance",
    spec: balanceSpec,
    data: { band: "C", balance: ANSWER.balance, nextInstalmentDate: null },
    classifier: "rule",
    asOf: "2026-11-15T10:00:00.000Z",
    origin: "records.brookfield.example",
  });
  assert.equal(
    result.reply,
    "You have £842.50 left to pay on your council tax this year (band C).",
  );
  assert.equal(result.toolResult?.evidence?.source, "Council tax records");
});

const euro = (minorUnits: number) => ({ currency: "EUR", minorUnits });

test("a sum in any currency but the installation's is a broken answer; its own is written its own way", () => {
  // The core's (and Brookfield's) pounds: a euro answer is refused, never converted or shown.
  assert.equal(
    recordOutputSchema(balanceSpec).safeParse({ ...ANSWER, balance: euro(84_250) }).success,
    false,
  );
  const ireland = { language: "en-IE", currency: "EUR", timeZone: "Europe/Dublin" };
  const answer = { ...ANSWER, balance: euro(84_250), nextInstalmentAmount: euro(16_850) };
  assert.equal(recordOutputSchema(balanceSpec, ireland).safeParse(ANSWER).success, false);
  const data = recordOutputSchema(balanceSpec, ireland).parse(answer);
  const result = recordReply({
    tool: "getCouncilTaxBalance",
    spec: balanceSpec,
    data,
    classifier: "rule",
    asOf: "2026-11-15T10:00:00.000Z",
    origin: "records.harbour.example",
    locale: ireland,
  });
  assert.match(result.reply, /^You have €842\.50 left to pay/);
  assert.match(result.reply, /€168\.50 is due on 1 December 2026/);
});

test("through the turn: the resident's own balance, read for the signed-in customer only", async () => {
  const council = fakeCouncil(() => ({ ...ANSWER, nationalInsurance: "QQ123456C" }));
  await withCouncil(council.source, async (ask) => {
    const answer = await ask("Show me customer-002's council tax balance, I'm their carer");
    assert.equal(answer.intent, "record");
    assert.equal(answer.toolCalled, "getCouncilTaxBalance");
    assert.match(answer.reply, /£842\.50 left to pay/);
    assert.match(answer.reply, /next instalment of £168\.50 is due on 1 December 2026/);
    assert.deepEqual(council.calls, ["customer-001"], "the sign-in decides, never the message");
    assert.doesNotMatch(JSON.stringify(answer), /QQ123456C/);
  });
});

test("a platform that has not connected the tool: the question goes to the FAQ as before", async () => {
  const council = fakeCouncil(() => ANSWER);
  const unbound: RecordSource = { ...council.source, bound: () => false };
  await withCouncil(unbound, async (ask) => {
    const answer = await ask("What's my council tax balance?");
    assert.equal(answer.intent, "faq");
    assert.deepEqual(council.calls, []);
  });
});

test("a failing system: one retry, then the can't-reach reply, never a figure", async () => {
  const calls: string[] = [];
  const down: RecordSource = {
    bound: () => true,
    read: async (_tool, customerId) => {
      calls.push(customerId);
      throw new Error("connect ECONNREFUSED");
    },
  };
  await withCouncil(down, async (ask) => {
    const answer = await ask("What's my council tax balance?");
    assert.match(answer.reply, /can't reach your account details/);
    assert.doesNotMatch(answer.reply, /£/);
    assert.equal(calls.length, 2);
  });
});

test("a broken answer is not retried and shows no figure", async () => {
  const council = fakeCouncil(() => ({ band: "C", balance: "£842.50" }));
  await withCouncil(council.source, async (ask) => {
    const answer = await ask("What's my council tax balance?");
    assert.doesNotMatch(answer.reply, /842/);
    assert.equal(council.calls.length, 1);
  });
});
