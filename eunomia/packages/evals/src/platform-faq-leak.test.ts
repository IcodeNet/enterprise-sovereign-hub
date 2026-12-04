import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { findLeaks, findLeaksInJsonl } from "./platform-faq-leak.js";

const DATASET = new URL("../data/datasets/platform-faq.jsonl", import.meta.url);

function kinds(text: string): string[] {
  return findLeaks(text, "example").map((leak) => leak.kind);
}

test("the platform FAQ dataset carries nothing that reads like a real platform's own text", () => {
  assert.deepEqual(findLeaksInJsonl(readFileSync(DATASET, "utf8")), []);
});

const QUESTIONS = new URL("../data/questions/", import.meta.url);

test("the question sets carry nothing that reads like a real platform's own text", () => {
  const files = readdirSync(QUESTIONS).filter((file) => file.endsWith(".jsonl"));
  assert.ok(files.length >= 14, `found ${files.length} question sets`);
  for (const file of files) {
    assert.deepEqual(findLeaksInJsonl(readFileSync(new URL(file, QUESTIONS), "utf8")), [], file);
  }
});

test("a name on the private list is found, and never echoed; with no list, names are not checked", () => {
  const names = new Set(["quillmere test savings"]);
  const found = findLeaks("Welcome to Quillmere Test Savings, your account", "example", names);
  assert.deepEqual(found, [
    { kind: "forbidden name", where: "example", detail: "a name on the private list" },
  ]);
  assert.deepEqual(findLeaks("Welcome to Quillmere Test Savings", "example", new Set()), []);
});

test("each kind of identifying detail is found (fictional examples)", () => {
  assert.deepEqual(kinds("See www.example-platform.co.uk/help"), ["web address"]);
  assert.deepEqual(kinds("Email help@example.org today"), ["email address"]);
  assert.deepEqual(kinds("Call us on 020 7946 0000"), ["phone number"]);
  assert.deepEqual(kinds("Founded in 2011, we"), ["founding year"]);
  assert.deepEqual(kinds("trusted by 450,000 customers"), ["client count"]);
  assert.deepEqual(kinds("the UK's leading savings platform"), ["market claim"]);
  assert.deepEqual(kinds("authorised by the FCA, number 123456"), ["regulator reference"]);
});

test("generic UK savings facts and the placeholder pass", () => {
  assert.deepEqual(
    findLeaks(
      "{{platform}} holds your money with banks; the FSCS protects up to £120,000 per banking group since 1 December 2025; the ISA allowance is £20,000.",
      "example",
    ),
    [],
  );
});
