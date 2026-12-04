import assert from "node:assert/strict";
import test from "node:test";
import { eunomiaTools, MOCK_DATA_VERSION } from "@eunomia/tools";
import { CUSTOMER_QUESTIONS } from "./customer-questions.js";
import { runAgent } from "./eunomia-agent.js";
import { classifyIntent } from "./intent-classifier.js";

const CUSTOMERS = ["customer-001", "customer-002", "customer-003", "customer-004", "customer-006"];
const QUESTIONS = [
  ...Object.values(CUSTOMER_QUESTIONS),
  "What was the limit before December 2025?",
  "Who are you?",
  "Tell me a joke",
];

/**
 * Roadmap item 2: every answer a tool produced carries one evidence shape,
 * naming that tool, its data source, when it was read and the data version.
 * Swept over every pill question and every customer, so a new branch that
 * forgets it fails here, not in front of a customer.
 */
test("every tool-backed answer carries evidence from the tool that produced it", async () => {
  process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";
  let toolBacked = 0;
  try {
    for (const customerId of CUSTOMERS) {
      for (const question of QUESTIONS) {
        const classification = await classifyIntent(
          question,
          { customerId },
          { allowModels: false },
        );
        const result = await runAgent(question, { customerId }, classification);
        if (result.toolCalled === null) continue;
        toolBacked += 1;
        const evidence = result.toolResult?.evidence;
        const where = `${customerId} "${question}"`;
        assert.ok(evidence, `${where}: no evidence`);
        assert.equal(evidence.tool, result.toolCalled, where);
        assert.equal(
          evidence.source,
          eunomiaTools[evidence.tool as keyof typeof eunomiaTools].source,
          where,
        );
        assert.equal(evidence.version, MOCK_DATA_VERSION, where);
        assert.ok(!Number.isNaN(Date.parse(evidence.asOf)), where);
        assert.ok(evidence.notes.length > 0, `${where}: no coverage notes`);
      }
    }
  } finally {
    delete process.env.EUNOMIA_PRIMARY_CLASSIFIER;
  }
  assert.ok(toolBacked >= 40, `only ${toolBacked} tool-backed answers were checked`);
});

test("the protection answer names the scheme rule it was worked out under", async () => {
  const result = await runAgent(
    CUSTOMER_QUESTIONS.coverage,
    { customerId: "customer-001" },
    { intent: "coverage", classifier: "rule" },
  );
  assert.ok(result.toolResult?.evidence?.notes.includes("Protection rule fscs-2026.1."));
});
