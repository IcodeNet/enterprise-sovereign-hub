import assert from "node:assert/strict";

interface PolicyAuditIssue {
  line?: number;
  reason: string;
}

interface PolicyAuditVerificationResult {
  ok: boolean;
}

interface PolicyAuditIssuesResult {
  issues: PolicyAuditIssue[];
}

interface PolicyAuditVerificationIssuesResult
  extends PolicyAuditVerificationResult, PolicyAuditIssuesResult {}

interface PolicyAuditEntriesResult {
  entries: number;
}

interface PolicyAuditAnchoredEntriesResult {
  anchoredEntries: number;
}

interface PolicyAuditAnchoredEntryHashResult {
  anchoredEntryHash: string;
}

interface PolicyAuditMigrationResult {
  migratedEntries: number;
  backupPath: string | null;
}

export function assertPolicyAuditVerificationOk(result: PolicyAuditVerificationResult): void {
  assert.equal(result.ok, true);
}

export function assertPolicyAuditVerificationFailed(result: PolicyAuditVerificationResult): void {
  assert.equal(result.ok, false);
}

export function assertPolicyAuditIssuesEmpty(result: PolicyAuditIssuesResult): void {
  assert.deepEqual(result.issues, []);
}

export function assertPolicyAuditVerificationClean(
  result: PolicyAuditVerificationResult & PolicyAuditIssuesResult,
): void {
  assertPolicyAuditVerificationOk(result);
  assertPolicyAuditIssuesEmpty(result);
}

export function assertPolicyAuditVerificationBothClean(
  firstResult: PolicyAuditVerificationResult & PolicyAuditIssuesResult,
  secondResult: PolicyAuditVerificationResult & PolicyAuditIssuesResult,
): void {
  assertPolicyAuditVerificationClean(firstResult);
  assertPolicyAuditVerificationClean(secondResult);
}

export function assertPolicyAuditVerificationCleanWithAnchoredEntries(
  result: PolicyAuditVerificationResult &
    PolicyAuditIssuesResult &
    PolicyAuditAnchoredEntriesResult,
  expectedAnchoredEntries: number,
): void {
  assertPolicyAuditVerificationClean(result);
  assertPolicyAuditAnchoredEntries(result, expectedAnchoredEntries);
}

export function assertPolicyAuditEntries(
  result: PolicyAuditEntriesResult,
  expectedEntries: number,
): void {
  assert.equal(result.entries, expectedEntries);
}

export function assertPolicyAuditAnchoredEntries(
  result: PolicyAuditAnchoredEntriesResult,
  expectedAnchoredEntries: number,
): void {
  assert.equal(result.anchoredEntries, expectedAnchoredEntries);
}

export function assertPolicyAuditAnchoredEntryHash(
  result: PolicyAuditAnchoredEntryHashResult,
  expectedAnchoredEntryHash: string,
): void {
  assert.equal(result.anchoredEntryHash, expectedAnchoredEntryHash);
}

export function assertPolicyAuditMigratedEntries(
  result: PolicyAuditMigrationResult,
  expectedMigratedEntries: number,
): void {
  assert.equal(result.migratedEntries, expectedMigratedEntries);
}

export function assertPolicyAuditMigrationBackupPath(
  result: PolicyAuditMigrationResult,
  expectedBackupPath: string | null,
): void {
  assert.equal(result.backupPath, expectedBackupPath);
}

export function assertPolicyAuditMigrationBackupPathPresent(
  result: PolicyAuditMigrationResult,
): string {
  assert.equal(typeof result.backupPath, "string");
  assert.ok((result.backupPath as string).length > 0);
  return result.backupPath as string;
}

export function assertPolicyAuditIssueReason(
  issues: PolicyAuditIssue[],
  expectedReason: string,
): void {
  assert.ok(
    issues.some((issue) => issue.reason === expectedReason),
    `expected issue reason: ${expectedReason}`,
  );
}

export function assertPolicyAuditIssueReasonIncludes(
  issues: PolicyAuditIssue[],
  expectedReasonFragment: string,
): void {
  assert.ok(
    issues.some((issue) => issue.reason.includes(expectedReasonFragment)),
    `expected issue reason containing: ${expectedReasonFragment}`,
  );
}

export function assertPolicyAuditIssueReasonStartsWith(
  issues: PolicyAuditIssue[],
  expectedReasonPrefix: string,
): void {
  assert.ok(
    issues.some((issue) => issue.reason.startsWith(expectedReasonPrefix)),
    `expected issue reason starting with: ${expectedReasonPrefix}`,
  );
}

export function assertPolicyAuditIssueReasonAtLine(
  issues: PolicyAuditIssue[],
  expectedReason: string,
  expectedLine: number,
): void {
  assert.ok(
    issues.some((issue) => issue.reason === expectedReason && issue.line === expectedLine),
    `expected issue reason at line ${expectedLine}: ${expectedReason}`,
  );
}

export function assertPolicyAuditVerificationFailedWithReason(
  result: PolicyAuditVerificationIssuesResult,
  expectedReason: string,
): void {
  assertPolicyAuditVerificationFailed(result);
  assertPolicyAuditIssueReason(result.issues, expectedReason);
}

export function assertPolicyAuditVerificationFailedWithMissingAuditFile(
  result: PolicyAuditVerificationIssuesResult,
): void {
  assertPolicyAuditVerificationFailedWithReason(result, "audit file missing");
}

export function assertPolicyAuditVerificationFailedWithMissingAnchorFile(
  result: PolicyAuditVerificationIssuesResult,
): void {
  assertPolicyAuditVerificationFailedWithReason(result, "anchor file missing");
}

export function assertPolicyAuditVerificationFailedWithMalformedAnchorLine(
  result: PolicyAuditVerificationIssuesResult,
): void {
  assertPolicyAuditVerificationFailedWithReason(result, "anchor line is not valid JSON");
}

export function assertPolicyAuditVerificationFailedWithEntryHashContentMismatch(
  result: PolicyAuditVerificationIssuesResult,
): void {
  assertPolicyAuditVerificationFailedWithReason(result, "entryHash does not match record content");
}

export function assertPolicyAuditVerificationFailedWithNoAnchorRecordForAuditPath(
  result: PolicyAuditVerificationIssuesResult,
): void {
  assertPolicyAuditVerificationFailedWithReason(result, "no anchor record for audit path");
}

export function assertPolicyAuditVerificationFailedWithAnchorEntriesRegression(
  result: PolicyAuditVerificationIssuesResult & PolicyAuditAnchoredEntriesResult,
  options: {
    expectedLine: number;
    expectedAnchoredEntries: number;
    previousMatchingAnchorEntries: number;
    regressedMatchingAnchorEntries: number;
  },
): void {
  assertPolicyAuditVerificationFailedWithReasonAtLineAndAnchoredEntries(
    result,
    `matching anchor entries regress from ${options.previousMatchingAnchorEntries} to ${options.regressedMatchingAnchorEntries}`,
    options.expectedLine,
    options.expectedAnchoredEntries,
  );
}

export function assertPolicyAuditVerificationFailedWithAnchorHashEvidenceDisagreement(
  result: PolicyAuditVerificationIssuesResult & PolicyAuditAnchoredEntriesResult,
  options: {
    expectedLine: number;
    expectedAnchoredEntries: number;
    matchingAnchorEntries: number;
  },
): void {
  assertPolicyAuditVerificationFailedWithReasonAtLineAndAnchoredEntries(
    result,
    `matching anchor entries ${options.matchingAnchorEntries} disagree on hash evidence`,
    options.expectedLine,
    options.expectedAnchoredEntries,
  );
}

export function assertPolicyAuditVerificationFailedWithReasonIncludes(
  result: PolicyAuditVerificationIssuesResult,
  expectedReasonFragment: string,
): void {
  assertPolicyAuditVerificationFailed(result);
  assertPolicyAuditIssueReasonIncludes(result.issues, expectedReasonFragment);
}

export function assertPolicyAuditVerificationFailedWithReasonStartsWith(
  result: PolicyAuditVerificationIssuesResult,
  expectedReasonPrefix: string,
): void {
  assertPolicyAuditVerificationFailed(result);
  assertPolicyAuditIssueReasonStartsWith(result.issues, expectedReasonPrefix);
}

export function assertPolicyAuditVerificationFailedWithReasonStartsWithAndReason(
  result: PolicyAuditVerificationIssuesResult,
  expectedReasonPrefix: string,
  expectedReason: string,
): void {
  assertPolicyAuditVerificationFailedWithReasonStartsWith(result, expectedReasonPrefix);
  assertPolicyAuditIssueReason(result.issues, expectedReason);
}

export function assertPolicyAuditVerificationFailedWithAnchorPathCanonicalizationFailureAndNoAnchorRecord(
  result: PolicyAuditVerificationIssuesResult,
): void {
  assertPolicyAuditVerificationFailedWithReasonStartsWithAndReason(
    result,
    "anchor record auditPath canonicalization failed:",
    "no anchor record for audit path",
  );
}

export function assertPolicyAuditVerificationFailedWithAnchoredFileSha256PrefixMismatch(
  result: PolicyAuditVerificationIssuesResult,
): void {
  assertPolicyAuditVerificationFailedWithReason(
    result,
    "anchored fileSha256 does not match anchored audit prefix",
  );
}

export function assertPolicyAuditVerificationFailedWithReasonAtLine(
  result: PolicyAuditVerificationIssuesResult,
  expectedReason: string,
  expectedLine: number,
): void {
  assertPolicyAuditVerificationFailed(result);
  assertPolicyAuditIssueReasonAtLine(result.issues, expectedReason, expectedLine);
}

export function assertPolicyAuditVerificationFailedWithReasonAtLineAndAnchoredEntries(
  result: PolicyAuditVerificationIssuesResult & PolicyAuditAnchoredEntriesResult,
  expectedReason: string,
  expectedLine: number,
  expectedAnchoredEntries: number,
): void {
  assertPolicyAuditVerificationFailedWithReasonAtLine(result, expectedReason, expectedLine);
  assertPolicyAuditAnchoredEntries(result, expectedAnchoredEntries);
}
