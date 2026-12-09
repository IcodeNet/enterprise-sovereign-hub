import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * A guard, not a proof: it scans the chat code (where every browser call to
 * the API lives) for string literals that begin with an API path.
 * A path built by joining strings would slip past it; review catches those.
 */
const CHAT_DIR = path.resolve(import.meta.dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}

/**
 * Browser code must not name ANY of the API's own paths: a string that starts
 * with "/v1/" is a direct call (or a path that would become one). Every call
 * goes to a web-server route under "/api/" instead (plan 0003, step 1).
 * `page-installation.ts` is the one exemption: it runs on the web server, while
 * the page is being built, not in the browser.
 */
const SERVER_SIDE_FILES = new Set(["page-installation.ts"]);
/** A string literal (", ' or `) that starts with "/v1/". */
const DIRECT_API_LITERAL = /["'`]\/v1\//g;

test("no browser code names an API path that starts with /v1/", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(CHAT_DIR)) {
    if (SERVER_SIDE_FILES.has(path.basename(file))) continue;
    const text = readFileSync(file, "utf8")
      // Comments may still describe the API's own routes.
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    for (const match of text.matchAll(DIRECT_API_LITERAL)) {
      const start = match.index + 1;
      offenders.push(`${path.relative(CHAT_DIR, file)} uses ${text.slice(start, start + 30)}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("the guard really catches a /v1/ literal", () => {
  for (const sample of [`fetch("/v1/dev/rows")`, "fetch(`/v1/goal`)", "fetch('/v1/chat')"]) {
    assert.equal([...sample.matchAll(DIRECT_API_LITERAL)].length, 1, sample);
  }
  assert.equal([...`fetch("/api/dev/rows")`.matchAll(DIRECT_API_LITERAL)].length, 0);
});
