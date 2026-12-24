/**
 * pnpm --filter @eunomia/api public-api-reference: writes docs/public-api-reference.md,
 * the partner API reference, from the API's own code (routes/public-api-reference.ts).
 *
 *   public-api-reference          write the file
 *   public-api-reference --check  fail if the committed file is out of date
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderPublicApiReference } from "../routes/public-api-reference.js";

const target = resolve(import.meta.dirname, "../../../../docs/public-api-reference.md");
const rendered = await renderPublicApiReference();

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(target, "utf8");
  } catch {}
  if (current !== rendered) {
    console.error(
      "docs/public-api-reference.md is out of date: run `pnpm --filter @eunomia/api public-api-reference` in eunomia/.",
    );
    process.exit(1);
  }
  console.log("docs/public-api-reference.md is up to date.");
} else {
  writeFileSync(target, rendered);
  console.log(`Wrote ${target}`);
}
