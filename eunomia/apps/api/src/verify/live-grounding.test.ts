import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { runAgent } from "../agent/eunomia-agent.js";
import { classifyIntent } from "../agent/intent-classifier.js";
import { buildApp } from "../server.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { readFile } from "node:fs/promises";
import { buildScores } from "../trace/langfuse-sink.js";
import { claimsVerifier, LIVE_REPLY_VERIFIERS } from "./live-grounding.js";

const CUSTOMERS = [
  "customer-001",
  "customer-002",
  "customer-003",
  "customer-004",
  "customer-005",
  "customer-006",
];
const QUESTIONS = [
  "What is my balance?",
  "Am I covered if a bank fails?",
  "What savings products are available?",
  "What was the limit before December 2025?",
  "What are the withdrawal rules and notice periods?",
];

/**
 * The reply built from the evidence is what a refused model reply falls back
 * to, so it must pass the same check. Before the total joined the evidence,
 * every balance reply failed here ("not in evidence: £157,500").
 */
test("every offline reply is grounded in its own evidence", async () => {
  process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";
  try {
    for (const customerId of CUSTOMERS) {
      for (const question of QUESTIONS) {
        const classification = await classifyIntent(
          question,
          { customerId },
          { allowModels: false },
        );
        const result = await runAgent(question, { customerId }, classification);
        for (const verifier of LIVE_REPLY_VERIFIERS) {
          const verdict = await verifier.check(result.reply, result);
          assert.ok(
            verdict.passed,
            `${verifier.id} ${customerId} "${question}": ${verdict.reason}`,
          );
        }
      }
    }
  } finally {
    delete process.env.EUNOMIA_PRIMARY_CLASSIFIER;
  }
});

interface ChatBody {
  reply: string;
  modelMode?: {
    used: string;
    fallbackReason: string | null;
    verdict?: { verifierId: string; category: string; reason: string };
  };
}

async function onlineTurn(
  composedReply: string,
  message = "What is my balance?",
  token = "demo-customer-001",
): Promise<ChatBody> {
  let body: ChatBody | undefined;
  await withTempDir("eunomia-live-grounding-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      onlineComposer: async () => composedReply,
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: `Bearer ${token}` },
        payload: { message, mode: "online", model: "gpt-4o-mini" },
      });
      assert.equal(response.statusCode, 200);
      body = response.json() as ChatBody;
    } finally {
      await app.close();
    }
  });
  assert.ok(body);
  return body;
}

test("a model reply with a figure not in the evidence is not served", async () => {
  // Measured live on 2026-11-03 (mistral, customer-001): the evidence total is £157,500.00.
  const body = await onlineTurn("Your total balance across all accounts is £272,500.00.");
  assert.equal(body.modelMode?.used, "offline");
  assert.equal(body.modelMode?.fallbackReason, "reply_not_grounded");
  assert.equal(body.modelMode?.verdict?.category, "ungrounded_number");
  assert.match(body.modelMode?.verdict?.reason ?? "", /£272,500/);
  assert.doesNotMatch(body.reply, /272,500/);
  assert.match(body.reply, /£157,500\.00/);
});

test("an outdated limit from the model's memory is not served", async () => {
  const body = await onlineTurn(
    "Yes, each bank protects up to £85,000 of your savings.",
    "Am I covered if a bank fails?",
  );
  assert.equal(body.modelMode?.fallbackReason, "reply_not_grounded");
  assert.doesNotMatch(body.reply, /85,000/);
});

test("a joint customer's reply that leaves out the account's total is not served", async () => {
  // A reply from the 4 Nov three-model FSCS run (customer-004): grounded, but no £60,000.
  const body = await onlineTurn(
    "Your £70,000 at Northfield Bank is fully protected because your share of the joint account is £30,000, which is well below the £120,000 limit per person.",
    "Am I covered if a bank fails?",
    "demo-customer-004",
  );
  assert.equal(body.modelMode?.used, "offline");
  assert.equal(body.modelMode?.verdict?.category, "joint_split_missing");
  assert.match(body.modelMode?.verdict?.reason ?? "", /£60,000\.00/);
  assert.match(body.reply, /£30,000\.00 of its £60,000\.00 is your share/);
});

test("a joint customer's reply with the split is served", async () => {
  const body = await onlineTurn(
    "All £70,000 you hold is protected. Your joint Easy Access Saver holds £60,000 in total, and your share is £30,000.",
    "Am I covered if a bank fails?",
    "demo-customer-004",
  );
  assert.equal(body.modelMode?.used, "online");
});

test("a model reply that quotes only evidence figures is served", async () => {
  const body = await onlineTurn(
    "You hold £157,500.00 in total: £12,500.00 and £80,000.00 with Northfield Bank, £65,000.00 with Harborview Savings.",
  );
  assert.equal(body.modelMode?.used, "online");
  assert.equal(body.modelMode?.fallbackReason, null);
  assert.match(body.reply, /in total/);
});

/**
 * Owner decision 2026-11-04: Langfuse alerts watch the grounding pass rate,
 * so every online turn's check is stored and sent as a boolean score named
 * after the check; an offline turn has none and never dilutes the rate.
 */
test("each online turn's reply check is stored and becomes a boolean score", async () => {
  await withTempDir("eunomia-reply-checks-", async (dir) => {
    const tracePath = join(dir, "traces.json");
    for (const [composed, expected] of [
      ["You hold £157,500.00 in total.", 1],
      ["Your total balance is £272,500.00.", 0],
    ] as const) {
      const app = buildApp({
        approvalStorePath: join(dir, "approvals.json"),
        challengeStorePath: join(dir, "challenges.json"),
        traceStorePath: tracePath,
        policyAuditPath: join(dir, "policy-audit.jsonl"),
        onlineComposer: async () => composed,
      });
      try {
        const response = await app.inject({
          method: "POST",
          url: "/v1/chat",
          headers: { authorization: "Bearer demo-customer-001" },
          payload: { message: "What is my balance?", mode: "online", model: "gpt-4o-mini" },
        });
        const traceId = (response.json() as { traceId: string }).traceId;
        const { records } = JSON.parse(await readFile(tracePath, "utf8")) as {
          records: Array<{
            traceId: string;
            replyChecks?: Array<{ verifierId: string; passed: boolean }>;
          }>;
        };
        const record = records.find((r) => r.traceId === traceId);
        assert.deepEqual(record?.replyChecks, [
          { verifierId: "grounding-figures", passed: expected === 1 },
          { verifierId: "joint-split-explained", passed: true },
          { verifierId: "claims-supported", passed: true },
          // "What is my balance?" asks for an amount, and the served reply shows one.
          { verifierId: "answer-completeness", passed: true },
        ]);
        const score = buildScores(record as never).find((s) => s.name === "grounding-figures");
        assert.deepEqual([score?.dataType, score?.value], ["BOOLEAN", expected]);
      } finally {
        await app.close();
      }
    }
  });
});

/**
 * Claims in words (roadmap item 1, still open until now). The two incidents
 * on record, 3 Nov, local models in online mode, customer-001: every figure
 * was grounded, yet the reply said "The excess is not covered" when all of it
 * is protected, and mentioned a joint account the customer does not have.
 */
const coverageOf = (customerId: string) =>
  runAgent(
    "Am I covered if a bank fails?",
    { customerId },
    { intent: "coverage", classifier: "rule" },
  );
const balanceOf = (customerId: string) =>
  runAgent("What is my balance?", { customerId }, { intent: "balance", classifier: "rule" });

test("claims: 'the excess is not covered' when all of it is protected is refused", async () => {
  const verdict = await claimsVerifier.check(
    "You hold £157,500.00, protected up to £120,000.00 per bank. The excess is not covered.",
    await coverageOf("customer-001"),
  );
  assert.equal(verdict.passed, false);
  assert.equal(verdict.category, "protection_contradicted");
});

test("claims: 'all of it is protected' when some is above the limit is refused", async () => {
  const verdict = await claimsVerifier.check(
    "Good news: all of your savings are fully protected by the FSCS.",
    await coverageOf("customer-006"),
  );
  assert.equal(verdict.passed, false);
  assert.equal(verdict.category, "protection_contradicted");
});

test("claims: a joint account the customer does not hold is refused, one they hold is not", async () => {
  const invented = await claimsVerifier.check(
    "Your total is £157,500.00, including your joint account at Northfield Bank.",
    await balanceOf("customer-001"),
  );
  assert.equal(invented.passed, false);
  assert.equal(invented.category, "joint_account_invented");
  const held = await claimsVerifier.check(
    "Your Northfield Bank Easy Access Saver is a joint account.",
    await coverageOf("customer-004"),
  );
  assert.equal(held.passed, true, held.reason);
});

test("claims: a rule stated as a condition is not a claim about this customer", async () => {
  const verdict = await claimsVerifier.check(
    "All £157,500.00 you hold is protected. Anything above £120,000.00 at one bank would not be protected.",
    await coverageOf("customer-001"),
  );
  assert.equal(verdict.passed, true, verdict.reason);
  const over = await claimsVerifier.check(
    "£30,000.00 at Northfield Bank is above the limit, so it is not protected.",
    await coverageOf("customer-006"),
  );
  assert.equal(over.passed, true, over.reason);
});

test("claims: the customer's saved goal counts as evidence for a joint account it names", async () => {
  const result = {
    ...(await balanceOf("customer-001")),
    goalFacts: [
      { label: "Your note", value: "Saving with my partner in our joint account for a house" },
    ],
  };
  const verdict = await claimsVerifier.check(
    "Your goal note says you are saving in your joint account for a house.",
    result,
  );
  assert.equal(verdict.passed, true, verdict.reason);
});

/**
 * Measured on 5 Nov 2026 (54 live turns, qwen3.5, mistral, gemma4:12b): 9 of
 * the check's 10 refusals were correct replies. These are their sentences,
 * word for word, beside the one real error it must still refuse.
 */
test("claims: '£0 not protected' agrees with evidence that none is unprotected", async () => {
  for (const sentence of [
    "You hold £157,500 in total, with £0 not covered by the FSCS limit of £120,000 per person since 1 December 2025.",
    "Your total holdings are £157,500.00, and currently, £0.00 is not protected.",
  ]) {
    const verdict = await claimsVerifier.check(sentence, await coverageOf("customer-001"));
    assert.equal(verdict.passed, true, verdict.reason);
  }
  for (const sentence of [
    "The rest of your savings, £0, is not protected.",
    "Currently, you have £0.00 not protected.",
  ]) {
    const verdict = await claimsVerifier.check(sentence, await coverageOf("customer-004"));
    assert.equal(verdict.passed, true, verdict.reason);
  }
});

test("claims: a figure above zero said to be unprotected, when none is, is still refused", async () => {
  const verdict = await claimsVerifier.check(
    "At Northfield Bank, £92,500 is not protected, and at Harborview Savings, £65,000 is not protected.",
    await coverageOf("customer-001"),
  );
  assert.equal(verdict.passed, false);
  assert.equal(verdict.category, "protection_contradicted");
});

test("claims: 'fully protected' about one bank is checked against that bank's own row", async () => {
  for (const sentence of [
    "Your £5,000 at Harborview Savings is fully covered.",
    "Your £5,000.00 at Harborview Savings is fully protected.",
    "Your holdings at Harborview Savings are fully covered.",
  ]) {
    const verdict = await claimsVerifier.check(sentence, await coverageOf("customer-006"));
    assert.equal(verdict.passed, true, verdict.reason);
  }
  const wrongBank = await claimsVerifier.check(
    "Your £150,000.00 at Northfield Bank is fully protected.",
    await coverageOf("customer-006"),
  );
  assert.equal(wrongBank.passed, false);
  assert.equal(wrongBank.category, "protection_contradicted");
});

/**
 * Seen in both live runs on 5 Nov 2026 (mistral, customer-006): the figures
 * check passed "£155,000 held there" about Northfield Bank because £155,000
 * is in the evidence, as the customer's total. A figure placed at a bank
 * must be that bank's own.
 */
test("claims: a figure placed at the wrong bank is refused", async () => {
  for (const sentence of [
    "If your bank, Northfield Bank, goes bust, £120,000 of your £155,000 held there will be protected by the FSCS as of December 2025.",
    "You have £155,000.00 at Northfield Bank.",
    "Northfield Bank (£5,000) is fully protected.",
  ]) {
    const verdict = await claimsVerifier.check(sentence, await coverageOf("customer-006"));
    assert.equal(verdict.passed, false, sentence);
    assert.equal(verdict.category, "figure_wrong_bank", sentence);
  }
});

test("claims: figures placed at their own bank pass, as the live replies put them", async () => {
  const cases: Array<[string, string, "coverage" | "balance"]> = [
    ["Your £5,000 at Harborview Savings is fully covered.", "customer-006", "coverage"],
    [
      "At Northfield Bank, you have £92,500, and at Harborview Savings, you have £65,000.",
      "customer-001",
      "coverage",
    ],
    [
      "At Northfield Bank, you have £150,000, meaning £30,000 is above your limit and not protected.",
      "customer-006",
      "coverage",
    ],
    [
      "You have £30,000.00 at Northfield Bank that is above your limit and not protected.",
      "customer-006",
      "coverage",
    ],
    [
      "You hold £70,000 in total at Northfield Bank, which is well below the limit of £120,000.",
      "customer-004",
      "coverage",
    ],
    [
      "You hold £157,500 total across Northfield Bank (£92,500) and Harborview Savings (£65,000).",
      "customer-001",
      "coverage",
    ],
    [
      "You have £12,500 in your Northfield Bank Easy Access Saver and £65,000 in your Harborview Savings 90-Day Notice Saver.",
      "customer-001",
      "balance",
    ],
  ];
  for (const [sentence, customerId, intent] of cases) {
    const result =
      intent === "coverage" ? await coverageOf(customerId) : await balanceOf(customerId);
    const verdict = await claimsVerifier.check(sentence, result);
    assert.equal(verdict.passed, true, `${sentence}: ${verdict.reason}`);
  }
});
