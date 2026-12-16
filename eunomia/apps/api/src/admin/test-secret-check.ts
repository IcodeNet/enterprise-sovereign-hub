/**
 * Test helper for the Settings panel's tests (routes/dev-settings*.test.ts):
 * fails when an answer's text holds a configured secret, a secret's shape, or
 * anything the repository's secret scan would flag.
 *
 * scripts/check-secrets.mjs runs secretlint with eunomia/.secretlintrc.json
 * over every tracked file; secretScanFindings runs the same scanner with the
 * same rules over one text, so the panel is held to the same patterns.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** eunomia/, where the secret scan's config and secretlint are installed. */
const EUNOMIA = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");

/**
 * The repository's secret scan over one text: secretlint, with the same rules
 * file, as scripts/check-secrets.mjs runs it. Returns the kinds it found.
 */
export function secretScanFindings(text: string): string[] {
  const require = createRequire(join(EUNOMIA, "package.json"));
  const pkgPath = require.resolve("secretlint/package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
    bin: string | { secretlint: string };
  };
  const bin = join(dirname(pkgPath), typeof pkg.bin === "string" ? pkg.bin : pkg.bin.secretlint);
  const run = spawnSync(
    process.execPath,
    [
      bin,
      "--format",
      "json",
      "--no-color",
      "--secretlintrc",
      join(EUNOMIA, ".secretlintrc.json"),
      "--stdinFileName",
      "settings-answer.json",
    ],
    { cwd: EUNOMIA, encoding: "utf8", input: text },
  );
  assert.ok(run.status === 0 || run.status === 1, `secretlint failed to run: ${run.stderr}`);
  const report = JSON.parse(run.stdout) as Array<{ messages: Array<{ messageId: string }> }>;
  return report.flatMap((file) => file.messages.map((message) => message.messageId));
}

/** Text shapes that are never allowed in the answer, whatever their value. */
const NEVER_SHAPES: Array<[string, RegExp]> = [
  ["an address with a user name and password", /[a-z][a-z0-9+.-]*:\/\/[^\s/"@:]+:[^\s/"@]+@/i],
  ["a database address", /postgres(ql)?:\/\//i],
  ["a bearer token", /bearer\s+\S/i],
  ["a model key", /\bsk-[A-Za-z0-9_-]{8,}/],
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

/** Fails naming each secret, secret shape or scanner finding in the answer's text. */
export function assertNoSecret(text: string, secrets: string[]): void {
  const problems: string[] = [];
  for (const secret of secrets) {
    if (text.includes(secret))
      problems.push(`a configured secret appears (${secret.length} chars)`);
  }
  for (const [what, shape] of NEVER_SHAPES) {
    if (shape.test(text)) problems.push(`${what} appears`);
  }
  for (const kind of secretScanFindings(text)) problems.push(`the secret scan found ${kind}`);
  // The text itself is not printed: on a failure it would put the secret in the log.
  assert.deepEqual(problems, [], "the answer shows a secret (its text is not printed here)");
}
