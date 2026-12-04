import test from "node:test";
import assert from "node:assert/strict";
import { summarizePolicyAuditSlo } from "./policy-audit-slo.js";
import type { PolicyAuditChainVerificationResult } from "@eunomia/api/policy-audit/contracts.js";

function verification(
  partial: Partial<PolicyAuditChainVerificationResult>,
): PolicyAuditChainVerificationResult {
  return {
    ok: partial.ok ?? true,
    entries: partial.entries ?? 0,
    issues: partial.issues ?? [],
  };
}

test("policy-audit SLO stays healthy when no issues", () => {
  const summary = summarizePolicyAuditSlo(verification({ ok: true, entries: 10, issues: [] }), {
    maxIssues: 0,
    requireFile: false,
    enforced: false,
  });

  assert.equal(summary.breached, false);
  assert.equal(summary.effectiveIssueCount, 0);
});

test("policy-audit SLO ignores missing file when requireFile is false", () => {
  const summary = summarizePolicyAuditSlo(
    verification({ ok: false, issues: [{ line: 0, reason: "audit file missing" }] }),
    { maxIssues: 0, requireFile: false, enforced: false },
  );

  assert.equal(summary.missingFile, true);
  assert.equal(summary.effectiveIssueCount, 0);
  assert.equal(summary.breached, false);
});

test("policy-audit SLO breaches when file is required and missing", () => {
  const summary = summarizePolicyAuditSlo(
    verification({ ok: false, issues: [{ line: 0, reason: "audit file missing" }] }),
    { maxIssues: 0, requireFile: true, enforced: true },
  );

  assert.equal(summary.breached, true);
  assert.ok(summary.reasons.some((reason) => reason.includes("required")));
});

test("policy-audit SLO breaches when issue count exceeds threshold", () => {
  const summary = summarizePolicyAuditSlo(
    verification({
      ok: false,
      issues: [
        { line: 2, reason: "entryHash does not match record content" },
        { line: 3, reason: "previousEntryHash does not match prior entryHash" },
      ],
    }),
    { maxIssues: 1, requireFile: false, enforced: true },
  );

  assert.equal(summary.breached, true);
  assert.equal(summary.effectiveIssueCount, 2);
  assert.ok(summary.reasons.some((reason) => reason.includes("exceeds threshold")));
});
