import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

import { isSha256Hex } from "../shared/hash.js";

export function readNonEmptyJsonlLines(text: string): string[] {
  return text
    .trim()
    .split("\n")
    .filter((line) => line.length > 0);
}

export async function readNonEmptyJsonlLinesFromFile(path: string): Promise<string[]> {
  return readNonEmptyJsonlLines(await readFile(path, "utf8"));
}

export function computePolicyAuditEntryHash(
  record: object,
  previousEntryHash: string | null,
): string {
  return createHash("sha256")
    .update(JSON.stringify({ ...record, previousEntryHash }))
    .digest("hex");
}

export function recomputeStoredPolicyAuditEntryHash(parsed: Record<string, unknown>): string {
  const recordForHash = { ...parsed };
  delete recordForHash.entryHash;
  return createHash("sha256").update(JSON.stringify(recordForHash)).digest("hex");
}

export function parseJsonRecordLine(line: string): Record<string, unknown> | null {
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function extractPolicyAuditEntryHash(parsed: Record<string, unknown>): string | null {
  const { entryHash } = parsed;
  return isSha256Hex(entryHash) ? entryHash : null;
}

export function hasPolicyAuditHashLinkMetadataKeys(parsed: Record<string, unknown>): boolean {
  return (
    Object.prototype.hasOwnProperty.call(parsed, "entryHash") ||
    Object.prototype.hasOwnProperty.call(parsed, "previousEntryHash")
  );
}

export function validatePolicyAuditChainLinkMetadata(
  parsed: Record<string, unknown>,
  index: number,
  previousEntryHash: string | null,
): { ok: true; entryHash: string } | { ok: false; reason: string } {
  const entryHash = extractPolicyAuditEntryHash(parsed);
  if (entryHash === null) {
    return { ok: false, reason: "entryHash is missing or not a sha256 hex string" };
  }
  const { previousEntryHash: parsedPreviousEntryHash } = parsed;

  if (index === 0) {
    if (parsedPreviousEntryHash !== null) {
      return { ok: false, reason: "first entry must have previousEntryHash=null" };
    }
  } else if (parsedPreviousEntryHash !== previousEntryHash) {
    return { ok: false, reason: "previousEntryHash does not match prior entryHash" };
  }

  return { ok: true, entryHash };
}
