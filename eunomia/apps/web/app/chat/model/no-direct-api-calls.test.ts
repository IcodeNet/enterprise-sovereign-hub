import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * A guard, not a proof: it scans the chat code (where every browser call to
 * the API lives today) for string literals that begin with a moved API path.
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
 * Browser code must not name these API paths (plan 0003, steps 1a and 1b: the everyday
 * calls and the realtime stream). The `/v1/dev` calls are still direct; they
 * move in step 1c.
 * `page-installation.ts` is exempt: it runs on the web server, not the browser.
 */
const MOVED_PATHS = [
  "/v1/goal",
  "/v1/models",
  "/v1/profiles",
  "/v1/installation",
  "/v1/feedback",
  "/v1/writes/",
  "/v1/realtime/stream",
];
const SERVER_SIDE_FILES = new Set(["page-installation.ts"]);

test("no browser code calls the moved API paths directly", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(CHAT_DIR)) {
    if (SERVER_SIDE_FILES.has(path.basename(file))) continue;
    const text = readFileSync(file, "utf8")
      // Comments may still describe the API's own routes.
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    for (const moved of MOVED_PATHS) {
      if (text.includes(`"${moved}`) || text.includes(`\`${moved}`)) {
        offenders.push(`${path.relative(CHAT_DIR, file)} uses ${moved}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});
