/**
 * The repository's CODEOWNERS file (.github/CODEOWNERS) names who must review
 * a change to the files that decide policy (E04, gap G3 in
 * docs/industrialisation/14-e04-policy-inventory.md). GitHub silently ignores
 * a line whose path matches nothing, so a renamed rule file would lose its
 * owner without anyone noticing. These tests fail instead.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const CODEOWNERS = join(REPO_ROOT, ".github/CODEOWNERS");

/** Each rule line's path (comments and blank lines skipped). */
function ownedPaths(): string[] {
  return readFileSync(CODEOWNERS, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.split(/\s+/)[0]!);
}

test("every path in CODEOWNERS exists, so no rule file has lost its owner", () => {
  const missing = ownedPaths().filter((path) => !existsSync(join(REPO_ROOT, path)));
  assert.deepEqual(missing, []);
});

test("the rule-set files from doc 14 and the owner-review files from doc 13 are owned", () => {
  const owned = new Set(ownedPaths());
  const mustBeOwned = [
    "/eunomia/apps/api/src/agent/action-policy.ts", // R1
    "/eunomia/apps/api/src/agent/tool-authority-policy.ts", // R2
    "/eunomia/apps/api/src/auth/permissions.ts", // R3
    "/eunomia/apps/api/src/auth/role-routes.ts", // R3
    "/eunomia/apps/api/src/auth/open-routes.ts", // R4
    "/eunomia/domains/", // R5
    "/eunomia/apps/api/src/approval/service.ts", // R6
    "/eunomia/apps/api/src/writes/service.ts", // R7
    "/eunomia/apps/api/src/platform/authenticate.ts", // R8
    "/eunomia/apps/api/src/shared/dev-tools.ts", // R9
    "/eunomia/apps/api/src/domain/domain-pack.ts", // R5
    "/eunomia/apps/api/src/domain/records.ts", // R5
    "/eunomia/apps/api/src/domain/writes.ts", // R5
    "/eunomia/apps/api/src/platform/tool-bindings.ts", // R5
    "/eunomia/apps/api/src/approval/executors.ts", // R6
    "/eunomia/apps/api/src/platform/keys.ts", // R8
    "/eunomia/apps/api/src/platform/customer-grants.ts", // R8
    "/eunomia/apps/api/src/routes/public-api.ts", // R8
    // Doc 13, "Areas that need an owner review first".
    "/eunomia/apps/api/src/agent/intent-classifier.ts",
    "/eunomia/apps/api/src/agent/intent-router.ts",
    "/eunomia/apps/api/src/verify/grounding.ts",
    "/eunomia/apps/api/src/verify/live-grounding.ts",
    "/eunomia/apps/api/src/verify/answer-completeness.ts",
    "/eunomia/apps/api/src/policy-audit/",
    "/eunomia/packages/evals/src/fscs-grounding-runner.ts",
    "/eunomia/packages/evals/src/jev-paradigm-compare-core.ts",
    "/eunomia/packages/evals/src/degradation-suite.ts",
    "/eunomia/packages/evals/src/adversarial-suite.ts",
    "/eunomia/packages/evals/src/preflight-probe.ts",
    "/.github/CODEOWNERS",
  ];
  assert.deepEqual(
    mustBeOwned.filter((path) => !owned.has(path)),
    [],
  );
});

test("every line names an owner", () => {
  const lines = readFileSync(CODEOWNERS, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  assert.deepEqual(
    lines.filter((line) => !/\s@\S+/.test(line)),
    [],
  );
});
