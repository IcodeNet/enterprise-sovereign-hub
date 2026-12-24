/**
 * The rows of a tool's answer card get unique React keys even where labels
 * repeat, so React's duplicate-key warning cannot come back (follow-up on
 * PR #206, issue #205). This file checks the key rule; the card itself is
 * drawn with repeated labels in components/ToolResultCard.test.ts.
 */
import assert from "node:assert/strict";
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
