/**
 * A tool's answer card, drawn as React would draw it, where row labels repeat:
 * the "What can you do?" rows ("Can" and "Won't" once per item), a holdings
 * table and a list of accounts. Every list of rows must give React unique
 * keys, so its warning "Encountered two children with the same key" cannot
 * come back (PR #206, issue #205).
 *
 * React gives that warning only while drawing in a browser, so the test
 * walks the card's elements itself and checks the keys of every list of
 * children, then draws the card to HTML to check every row is shown.
 *
 * The card imports a CSS module, which Node cannot load, so a `.css` handler
 * is added to Node's module loader first, as in PartnersPanel.test.ts.
 */
import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import React, { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UK_LOCALE } from "../model/locale";
import type { ToolResult } from "../model/types";

type Loader = (module: { exports: unknown }, filename: string) => void;
const extensions = (Module as unknown as { _extensions: Record<string, Loader> })._extensions;
extensions[".css"] = (module) => {
  module.exports = new Proxy(
    {},
    { get: (_target, key) => (key === "__esModule" ? undefined : String(key)) },
  );
};
(globalThis as { React?: typeof React }).React = React;

const WHAT_CAN_YOU_DO: ToolResult = {
  title: "What I can do",
  rows: [
    { label: "Can", value: "Show your account balances" },
    { label: "Can", value: "Show recent transactions" },
    { label: "Won't", value: "Move money without your confirmation" },
    { label: "Won't", value: "Give investment advice" },
  ],
};

const ACCOUNTS: ToolResult = {
  title: "Your accounts",
  rows: [
    { label: "Current account", value: "£1,200.00" },
    { label: "Current account", value: "£35.10" },
  ],
};

const HOLDINGS: ToolResult = {
  title: "Your holdings",
  rows: [],
  table: {
    columns: ["Name", "Value"],
    rows: [
      { label: "Fund", cells: ["Global Index", "£4,000.00"] },
      { label: "Fund", cells: ["UK Bonds", "£1,500.00"] },
      { label: "Shares", cells: ["Harbour plc", "£900.00"] },
    ],
  },
};

/**
 * Walks the card's element tree (its own elements only: function components
 * such as the chart are not called) and gives back every key it finds, and
 * every list of children in which a key repeats. A list written out in the
 * JSX (a heading, then the rows) has no keys; a list made by `map` must.
 */
function walkKeys(node: ReactNode, found = { keys: [] as string[], repeats: [] as string[] }) {
  if (Array.isArray(node)) {
    const keys = node.filter(isValidElement).flatMap((element) => element.key ?? []);
    const repeated = keys.filter((key, index) => keys.indexOf(key) !== index);
    if (repeated.length > 0) found.repeats.push(repeated.join(", "));
    found.keys.push(...keys);
    for (const child of node) walkKeys(child, found);
  } else if (isValidElement<{ children?: ReactNode }>(node)) {
    if (node.key !== null) found.keys.push(node.key);
    walkKeys(node.props.children, found);
  }
  return found;
}

async function card(toolResult: ToolResult) {
  const { ToolResultCard } = await import("./ToolResultCard");
  const props = { toolResult, locale: UK_LOCALE, devTools: false };
  return {
    // The card uses no hooks, so calling it gives the elements React would draw.
    tree: ToolResultCard(props),
    html: renderToStaticMarkup(createElement(ToolResultCard, props)).replaceAll("&#x27;", "'"),
  };
}

test("'What can you do?' rows, with 'Can' and 'Won't' repeated, all have unique keys", async () => {
  const { tree, html } = await card(WHAT_CAN_YOU_DO);
  const { keys, repeats } = walkKeys(tree);
  assert.deepEqual(repeats, []);
  assert.equal(new Set(keys).size, WHAT_CAN_YOU_DO.rows.length, "every row has its own key");
  for (const row of WHAT_CAN_YOU_DO.rows)
    assert.ok(html.includes(`<dd>${row.value}</dd>`), row.value);
  assert.equal(html.match(/<dt>Can<\/dt>/g)?.length, 2);
  assert.equal(html.match(/<dt>Won't<\/dt>/g)?.length, 2);
});

test("account rows with the same label all have unique keys", async () => {
  const { tree, html } = await card(ACCOUNTS);
  const { keys, repeats } = walkKeys(tree);
  assert.deepEqual(repeats, []);
  assert.equal(new Set(keys).size, ACCOUNTS.rows.length, "every row has its own key");
  assert.equal(html.match(/<dt>Current account<\/dt>/g)?.length, 2);
});

test("holdings table rows with the same label all have unique keys", async () => {
  const { tree, html } = await card(HOLDINGS);
  const { repeats } = walkKeys(tree);
  assert.deepEqual(repeats, []);
  assert.equal(html.match(/<th scope="row">Fund<\/th>/g)?.length, 2);
  assert.ok(html.includes("<td>UK Bonds</td>"));
});

test("the key walk itself catches a repeated key", () => {
  const repeated = [createElement("div", { key: "Can" }), createElement("div", { key: "Can" })];
  assert.deepEqual(walkKeys(createElement("dl", null, repeated)).repeats, ["Can"]);
});
