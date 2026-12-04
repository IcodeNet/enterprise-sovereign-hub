import assert from "node:assert/strict";
import test from "node:test";
import type { FaqUnit } from "./parse.js";
import { terms, unitSearch } from "./unit-search.js";

const unit = (id: string, segment: string, question: string, answer: string): FaqUnit => ({
  id,
  documentId: "t",
  documentTitle: "T",
  description: "D",
  section: "Accounts",
  question,
  answer,
  segment,
  source: "test",
  asOf: "2026-11-04",
  breadcrumb: `T > Accounts > ${question}`,
});

const units = [
  unit("p/open", "personal", "How do I open an account?", "Apply online."),
  unit("p/who", "personal", "Who can open an account?", "UK residents aged 18 or over."),
  unit("b/open", "business", "How do I open an account?", "Apply online with company details."),
  unit("p/isa", "personal", "Can I hold a cash ISA?", "Yes, one cash ISA a tax year."),
];

test("terms drop filler, keep question words and short words, and remove a plural s", () => {
  assert.deepEqual(terms("How do I open my ISAs?"), ["how", "open", "isa"]);
});

test("only the customer's own segment is searched", () => {
  const ids = unitSearch(units, "How do I open an account?", { segment: "business" }).map(
    (u) => u.id,
  );
  assert.deepEqual(ids, ["b/open"]);
});

test("the question word separates how from who, and a rare word outranks a common one", () => {
  assert.equal(
    unitSearch(units, "How do I open an account?", { segment: "personal" })[0]?.id,
    "p/open",
  );
  assert.equal(
    unitSearch(units, "Who can open an account?", { segment: "personal" })[0]?.id,
    "p/who",
  );
  assert.equal(unitSearch(units, "Can I open an ISA?", { segment: "personal" })[0]?.id, "p/isa");
});

test("nothing matching gives nothing, not the nearest unit", () => {
  assert.deepEqual(unitSearch(units, "mortgage rates", { segment: "personal" }), []);
});
