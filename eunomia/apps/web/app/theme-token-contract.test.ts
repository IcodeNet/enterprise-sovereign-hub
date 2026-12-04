import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import ts from "typescript";

const webRoot = resolve(import.meta.dirname, "..");

async function readWebFile(relativePath: string): Promise<string> {
  return readFile(resolve(webRoot, relativePath), "utf8");
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function stripCssComments(value: string): string {
  return value.replace(/\/\*[\s\S]*?\*\//g, "");
}

function hasRuntimeImport(sourceText: string, specifier: string): boolean {
  const sourceFile = ts.createSourceFile(
    "layout.tsx",
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  return sourceFile.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      statement.importClause === undefined &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === specifier,
  );
}

test("layout imports shared design-token CSS", async () => {
  const layout = await readWebFile("app/layout.tsx");
  assert.equal(hasRuntimeImport(layout, "@eunomia/design-tokens/theme.css"), true);
});

test("web scripts rebuild design tokens before dev/build/start", async () => {
  const packageJsonText = await readWebFile("package.json");
  const packageJson = JSON.parse(packageJsonText) as {
    scripts?: Record<string, string>;
  };

  assert.equal(packageJson.scripts?.predev, "pnpm --filter @eunomia/design-tokens build");
  assert.equal(packageJson.scripts?.prebuild, "pnpm --filter @eunomia/design-tokens build");
  assert.equal(packageJson.scripts?.prestart, "pnpm --filter @eunomia/design-tokens build");
});

test("chat theme uses token variables for a solid primary action", async () => {
  const css = await readWebFile("app/chat/page.module.css");

  assert.match(css, /var\(--eunomia-color-accent\)/);
  assert.match(css, /var\(--eunomia-color-accent-strong\)/);
  assert.match(css, /var\(--eunomia-color-accent-text\)/);

  const primaryButtonBlock = css.match(/\.primaryButton\s*\{[\s\S]*?\}/)?.[0] ?? "";
  assert.notEqual(primaryButtonBlock, "");

  const primaryButtonWithoutComments = stripCssComments(primaryButtonBlock);

  const declarations = new Map(
    Array.from(
      primaryButtonWithoutComments.matchAll(/([a-z-]+)\s*:\s*([^;]+);/gi),
      ([, property, value]) => [property.toLowerCase(), normalizeWhitespace(value)],
    ),
  );

  assert.equal(declarations.get("border"), "1px solid var(--eunomia-color-accent)");
  assert.equal(declarations.get("background"), "var(--eunomia-color-accent)");
  assert.equal(declarations.get("color"), "var(--eunomia-color-accent-text)");
  assert.equal(declarations.has("background-color"), false);
  assert.equal(declarations.has("border-color"), false);
});

test("layout imports the shared controls, so every select gets the same caret", async () => {
  const layout = await readWebFile("app/layout.tsx");
  assert.equal(hasRuntimeImport(layout, "@eunomia/design-tokens/controls.css"), true);
  const css = await readWebFile("app/chat/page.module.css");
  assert.equal(
    /select[^{]*\{[^}]*appearance:\s*none/.test(css),
    false,
    "a screen draws its own caret",
  );
});

/**
 * Buttons, chips, text fields and disclosures come from the design-tokens
 * package (owner, 2026-11-06: one look, changed by a platform's theme). The
 * screen-level classes they replaced must not come back.
 */
test("screens use the shared controls, not their own button and field classes", async () => {
  const css = await readWebFile("app/chat/page.module.css");
  for (const retired of [
    "hintButton",
    "feedbackButton",
    "consentSubmit",
    "goalSecondary",
    "traceExportButton",
    "inputField",
  ]) {
    assert.equal(new RegExp(`\\.${retired}\\b`).test(css), false, `.${retired} is back`);
  }
});

/**
 * A platform's radius only reaches a panel that takes it from a token. Round
 * shapes (50%) and hairline marks of 2px or less are drawings, not panels.
 */
test("the chat screen takes every corner radius from a token", async () => {
  const css = stripCssComments(await readWebFile("app/chat/page.module.css"));
  const fixed = Array.from(css.matchAll(/border-radius:\s*([^;]+);/g), ([, value]) => value)
    .filter((value) => !value.includes("var(--eunomia-radius-"))
    .filter((value) => value !== "50%" && !/^[0-2]px$/.test(value));
  assert.deepEqual(fixed, []);
});
