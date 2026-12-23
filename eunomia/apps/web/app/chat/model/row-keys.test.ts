/**
 * The rows of a tool's answer card get unique React keys even where labels
 * repeat, so React's duplicate-key warning cannot come back (follow-up on
 * PR #206, issue #205). The card itself is drawn inside assistant-ui, so the
 * test checks the key rule and that the card uses it for both its list rows
 * and its table rows.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { rowKey } from "./row-keys";

const keysOf = (rows: { label: string }[]) => rows.map((row, index) => rowKey(index, row.label));
const unique = (keys: string[]) => new Set(keys).size === keys.length;

test("'What can you do?' rows, with 'Can' and 'Won't' repeated, get unique keys", () => {
  const rows = [
    { label: "Can", value: "Show your account balances" },
    { label: "Can", value: "Show recent transactions" },
    { label: "Can", value: "Explain a charge" },
    { label: "Won't", value: "Move money without your confirmation" },
    { label: "Won't", value: "Give investment advice" },
  ];
  assert.ok(unique(keysOf(rows)), keysOf(rows).join(", "));
});

test("table rows with repeated labels (holdings, accounts) get unique keys", () => {
  const holdings = [{ label: "Fund" }, { label: "Fund" }, { label: "Shares" }, { label: "Fund" }];
  const accounts = [{ label: "Current account" }, { label: "Current account" }];
  assert.ok(unique(keysOf(holdings)));
  assert.ok(unique(keysOf(accounts)));
});

test("the answer card keys both its list rows and its table rows with rowKey", () => {
  const source = readFileSync(
    path.resolve(import.meta.dirname, "../components/EunomiaThread.tsx"),
    "utf8",
  );
  const uses = source.match(/key=\{rowKey\(rowIndex, row\.label\)\}/g) ?? [];
  assert.equal(uses.length, 2, "the <tr> and the list row should both use rowKey");
  assert.doesNotMatch(source, /key=\{row\.label\}/, "a row is keyed by its label alone");
});
