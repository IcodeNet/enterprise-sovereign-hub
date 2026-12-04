import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import type { PolicyAuditRecord } from "./store.js";

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function makePolicyAuditRecord(index: number): PolicyAuditRecord {
  return {
    traceId: `trace-${index}`,
    customerId: "customer-001",
    intent: "balance",
    riskTier: "low",
    actionClass: "read",
    requiresReviewerApproval: false,
    decision: "allow",
    outcome: "reply_served",
    incidentTaxonomy: "successful_controlled_operation",
    controlCategory: "action_policy",
    timestamp: new Date(1700000000000 + index).toISOString(),
  };
}

export function legacyPolicyAuditJson(traceId: string, timestampMs = 1700000000001): string {
  return JSON.stringify({
    ...makePolicyAuditRecord(1),
    traceId,
    timestamp: new Date(timestampMs).toISOString(),
  });
}

export function parsePolicyAuditJsonObject(line: string): Record<string, unknown> {
  return JSON.parse(line) as Record<string, unknown>;
}

export function parsePolicyAuditJsonLines<T>(lines: string[]): T[] {
  return lines.map((line) => JSON.parse(line) as T);
}

export async function readPolicyAuditJsonLines(path: string): Promise<string[]> {
  return (await readFile(path, "utf8"))
    .trim()
    .split("\n")
    .filter((line) => line.length > 0);
}

export async function readFirstPolicyAuditJsonLine(path: string): Promise<string> {
  const [firstLine] = await readPolicyAuditJsonLines(path);
  if (firstLine === undefined) {
    throw new Error(`policy audit fixture expected at least one line: ${path}`);
  }
  return firstLine;
}

export function assertPolicyAuditTextContainsTraceId(content: string, traceId: string): void {
  const escapedTraceId = escapeRegExpLiteral(traceId);
  assert.match(content, new RegExp(`"traceId":"${escapedTraceId}"`));
}

export function assertPolicyAuditTextExcludesEntryHash(content: string): void {
  assert.ok(!content.includes("entryHash"));
}

export function assertPolicyAuditObjectAuditPath(
  record: { auditPath: string } | Record<string, unknown>,
  expectedAuditPath: string,
): void {
  assert.equal(record.auditPath, expectedAuditPath);
}

export function assertPolicyAuditJsonLineCount(lines: string[], expectedCount: number): void {
  assert.equal(lines.length, expectedCount);
}

export function assertPolicyAuditHashChainLinks(
  entries: Array<{ previousEntryHash: string | null; entryHash: string }>,
): void {
  assert.ok(entries.length > 0);
  assert.equal(entries[0].previousEntryHash, null);
  for (let i = 1; i < entries.length; i += 1) {
    assert.equal(entries[i].previousEntryHash, entries[i - 1].entryHash);
  }
}

export function assertPolicyAuditEntryHashSha256(value: string): void {
  assert.equal(typeof value, "string");
  assert.equal(value.length, 64);
}

export function assertPolicyAuditTextUnchanged(actual: string, expected: string): void {
  assert.equal(actual, expected);
}

export async function assertPolicyAuditRejectsLockTimeout(
  operation: () => Promise<unknown>,
): Promise<void> {
  await assert.rejects(operation, /policy audit lock timeout/i);
}

export async function assertPolicyAuditMigrationRejectsEntryHashContentMismatch(
  operation: () => Promise<unknown>,
): Promise<void> {
  await assert.rejects(operation, /existing entryHash does not match content/i);
}

export async function assertPolicyAuditMigrationRejectsMalformedEntryHash(
  operation: () => Promise<unknown>,
): Promise<void> {
  await assert.rejects(operation, /existing entryHash is missing or not a sha256 hex string/i);
}
