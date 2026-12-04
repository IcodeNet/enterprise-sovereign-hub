import assert from "node:assert/strict";
import test from "node:test";
import { followLinks } from "./follow-links.js";
import type { FaqUnit } from "./parse.js";
import type { BundleLink } from "./setup-check.js";

const unit = (id: string, segment = "personal"): FaqUnit => ({
  id,
  documentId: "d",
  documentTitle: "T",
  description: "D",
  section: "S",
  question: `${id}?`,
  answer: `About ${id}.`,
  segment,
  source: "test",
  asOf: "2026-11-04",
  breadcrumb: `T > S > ${id}?`,
});
const units = [unit("a"), unit("b"), unit("c"), unit("biz", "business"), unit("look")];
const hit = (id: string) => ({ id, text: `${id}?\nAbout ${id}.` });

test("a depends_on link is followed one hop, never along a chain", () => {
  const links: BundleLink[] = [
    { from: "a", to: "b", type: "depends_on" },
    { from: "b", to: "c", type: "depends_on" },
  ];
  assert.deepEqual(
    followLinks([hit("a")], units, links).map((r) => r.id),
    ["a", "b"],
  );
});

test("look-alike links are not followed, and nothing crosses customer types", () => {
  const links: BundleLink[] = [
    { from: "a", to: "look", type: "contrasts_with" },
    { from: "a", to: "biz", type: "depends_on" },
  ];
  assert.deepEqual(
    followLinks([hit("a")], units, links).map((r) => r.id),
    ["a"],
  );
});

test("a unit already retrieved is not added twice", () => {
  const links: BundleLink[] = [{ from: "a", to: "b", type: "depends_on" }];
  assert.deepEqual(
    followLinks([hit("a"), hit("b")], units, links).map((r) => r.id),
    ["a", "b"],
  );
});
