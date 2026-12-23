/**
 * Keeps the contract types and their document in step: every outcome and
 * every attribute the widget reads is explained in
 * docs/scenario-player-contract.md, the pinned version is the one the
 * document names, and no file here imports a Eunomia package.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  GENAI_CONVENTIONS,
  TURN_CONTRACT_VERSION,
  TURN_OUTCOMES,
  WIDGET_ATTRIBUTES,
} from "./index.js";

const DOC = readFileSync(
  join(import.meta.dirname, "../../../docs/scenario-player-contract.md"),
  "utf8",
);

test("the document explains every outcome", () => {
  for (const outcome of TURN_OUTCOMES) assert.match(DOC, new RegExp(`\`${outcome}\``), outcome);
});

test("the document lists every attribute the widget reads", () => {
  for (const name of Object.keys(WIDGET_ATTRIBUTES))
    assert.ok(DOC.includes(`\`${name}\``), `${name} is not in the document`);
});

test("the document names the pinned conventions version and the contract version", () => {
  assert.ok(DOC.includes(`v${GENAI_CONVENTIONS.version}`));
  assert.ok(DOC.includes(TURN_CONTRACT_VERSION));
});

test("no file in this package imports a Eunomia package", () => {
  for (const name of readdirSync(import.meta.dirname)) {
    const text = readFileSync(join(import.meta.dirname, name), "utf8");
    assert.doesNotMatch(text, /from\s+["']@eunomia\//, name);
    assert.doesNotMatch(text, /from\s+["']\.\.\/\.\.\/\.\.\//, name);
  }
});
