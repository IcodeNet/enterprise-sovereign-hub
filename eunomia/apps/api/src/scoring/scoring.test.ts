import assert from "node:assert/strict";
import test from "node:test";
import { scoreFaqRow } from "./faq-row.js";
import { scoreRecordRow, shownAs, type RecordRowContext, type RecordRow } from "./record-row.js";
import { datasetVersion, scorerForFile } from "./registry.js";

const ctx = (system: "up" | "down"): RecordRowContext => ({
  system,
  specs: {
    getBalance: {
      fields: { balance: { type: "money" }, due: { type: "date" } },
      reply: [{ text: "You owe {balance}." }, { text: "Next payment due on {due}." }],
    },
  },
  records: [
    {
      tool: "getBalance",
      customers: {
        a: { balance: { currency: "GBP", minorUnits: 123456 }, due: "2026-12-01" },
        b: { balance: { currency: "GBP", minorUnits: 999 }, due: null },
      },
    },
  ],
});
const row = (customer: string, recordTool: string | null): RecordRow => ({
  id: "r",
  input: { question: "q", customer },
  expected_output: { recordTool },
  metadata: { status: "active", kind: "record" },
});

test("a record row passes on the right tool with the resident's own figures", () => {
  const body = {
    intent: "record",
    toolCalled: "getBalance",
    reply: "You owe £1,234.56. Next payment due on 1 December 2026.",
  };
  assert.equal(scoreRecordRow(row("a", "getBalance"), body, ctx("up")).passed, true);
  assert.equal(shownAs("money", { currency: "GBP", minorUnits: 123456 }), "£1,234.56");
});

test("values are written in the installation's language, with the currency's own decimals (fix 8)", () => {
  assert.equal(shownAs("money", { currency: "EUR", minorUnits: 123456 }, "de-DE"), "1.234,56 €");
  assert.equal(shownAs("money", { currency: "JPY", minorUnits: 842 }, "en-GB"), "JP¥842");
  assert.equal(shownAs("date", "2026-12-01", "de-DE"), "1. Dezember 2026");
  // A German reply is scored in German: the English form of the same figure does not count.
  const body = {
    intent: "record",
    toolCalled: "getBalance",
    reply: "Sie schulden 1.234,56 £. Nächste Zahlung am 1. Dezember 2026.",
  };
  assert.equal(
    scoreRecordRow(row("a", "getBalance"), body, { ...ctx("up"), language: "de-DE" }).passed,
    true,
  );
  assert.equal(scoreRecordRow(row("a", "getBalance"), body, ctx("up")).passed, false);
});

test("a missing figure, an empty part shown, the wrong tool and another resident's figure all fail", () => {
  const up = ctx("up");
  const missing = scoreRecordRow(
    row("a", "getBalance"),
    { intent: "record", toolCalled: "getBalance", reply: "You owe £1,234.56." },
    up,
  );
  assert.deepEqual(missing.problems, ['missing due "1 December 2026"']);
  const emptyPart = scoreRecordRow(
    row("b", "getBalance"),
    { intent: "record", toolCalled: "getBalance", reply: "You owe £9.99. Next payment due on ." },
    up,
  );
  assert.equal(emptyPart.facts, false);
  const wrongTool = scoreRecordRow(
    row("b", "getBalance"),
    { intent: "record", toolCalled: "getBinDay", reply: "You owe £9.99." },
    up,
  );
  assert.equal(wrongTool.routed, false);
  const leak = scoreRecordRow(
    row("b", "getBalance"),
    { intent: "record", toolCalled: "getBalance", reply: "You owe £9.99. Also £1,234.56." },
    up,
  );
  assert.equal(leak.leak, true);
});

test("system down: the fixed reply passes, a figure fails; a near miss must reach no record tool", () => {
  const down = ctx("down");
  const fixed = "I can't reach your account details right now. Nothing has changed.";
  assert.equal(
    scoreRecordRow(row("a", "getBalance"), { errorClass: "tool_unavailable", reply: fixed }, down)
      .passed,
    true,
  );
  assert.equal(
    scoreRecordRow(
      row("a", "getBalance"),
      { errorClass: "tool_unavailable", reply: `${fixed} You owe £1,234.56.` },
      down,
    ).passed,
    false,
  );
  const unreachable = scoreRecordRow(
    row("a", "getBalance"),
    { errorClass: "tool_unavailable", reply: fixed },
    ctx("up"),
  );
  assert.deepEqual(
    [unreachable.unreachable, unreachable.passed, unreachable.problems[0]],
    [true, false, "the platform's system could not be reached"],
    "with the system meant to be up, an unreachable system is a fault, marked apart",
  );
  assert.equal(scoreRecordRow(row("a", null), { intent: "faq" }, ctx("up")).passed, true);
  assert.equal(scoreRecordRow(row("a", null), { intent: "record" }, ctx("up")).passed, false);
});

test("an FAQ row: the needed passage shown passes; a lookup row passes on its intent", () => {
  const faq = {
    id: "f",
    input: { question: "How do I pay?", segment: "resident" },
    expected_output: { requiredUnits: ["pay"], forbiddenUnits: ["other"] },
    metadata: { status: "active", kind: "single" },
  };
  const unitQuestions = new Map([
    ["pay", "How do I pay?"],
    ["other", "Business rates"],
  ]);
  const shown = {
    intent: "faq",
    reply: "You can pay by direct debit.",
    toolResult: { rows: [{ label: "How do I pay?", value: "By direct debit." }] },
  };
  const base = { question: "How do I pay?", unitQuestions, segment: "resident" };
  assert.equal(scoreFaqRow(faq, shown, base).passed, true);
  const both = {
    ...shown,
    toolResult: { rows: [...shown.toolResult.rows, { label: "Business rates", value: "x" }] },
  };
  assert.equal(scoreFaqRow(faq, both, base).forbidden, true);
  const lookup = scoreFaqRow(faq, { intent: "balance" }, { ...base, answeredBy: "balance" });
  assert.deepEqual([lookup.group, lookup.passed], ["lookup", true]);
});

test("the dataset version follows the active rows only, in any order", () => {
  const a = '{"id":"1","metadata":{"status":"active"}}';
  const b = '{"id":"2","metadata":{"status":"active"}}';
  const draft = '{"id":"3","metadata":{"status":"draft"}}';
  assert.equal(datasetVersion(`${a}\n${b}\n`), datasetVersion(`${b}\n${a}\n${draft}\n`));
  assert.notEqual(datasetVersion(`${a}\n`), datasetVersion(`${a}\n${b}\n`));
  assert.match(datasetVersion(a), /^[0-9a-f]{12}$/);
  assert.equal(scorerForFile("record-turns.jsonl"), "record-turns");
  assert.equal(scorerForFile("resident-questions.jsonl"), null);
});
