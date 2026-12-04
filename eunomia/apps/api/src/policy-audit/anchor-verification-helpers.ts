import { realpath, stat } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";

import type { PolicyAuditAnchorRecord, PolicyAuditChainIssue } from "./contracts.js";
import { cliErrorMessage } from "./cli-error-message.js";
import { parseJsonRecordLine } from "./chain-helpers.js";
import { isSha256Hex } from "../shared/hash.js";
import { isEnoentError } from "../shared/node-error.js";

export interface MatchingAnchorRecord {
  anchor: PolicyAuditAnchorRecord;
  lineNumber: number;
}

type ParsedAnchorLineResult =
  | { ok: true; anchor: PolicyAuditAnchorRecord }
  | { ok: false; issue: PolicyAuditChainIssue };

export async function canonicalizeAnchorAuditPath(path: string): Promise<string> {
  const resolved = resolvePath(path);
  try {
    return realpath(resolved);
  } catch (error: unknown) {
    if (isEnoentError(error) === false) {
      throw error;
    }
    return resolved;
  }
}

export async function canonicalizeAnchorAuditPathOrCollectIssue(
  path: string,
  line: number,
  reasonPrefix: string,
  issues: PolicyAuditChainIssue[],
): Promise<string | null> {
  try {
    return await canonicalizeAnchorAuditPath(path);
  } catch (error: unknown) {
    issues.push({
      line,
      reason: `${reasonPrefix}: ${cliErrorMessage(error)}`,
    });
    return null;
  }
}

export async function pathsReferenceSameFile(pathA: string, pathB: string): Promise<boolean> {
  try {
    const [statA, statB] = await Promise.all([stat(pathA), stat(pathB)]);
    return statA.dev === statB.dev && statA.ino === statB.ino;
  } catch {
    return false;
  }
}

export function readAnchoredPrefixFromRawText(rawText: string, entries: number): string | null {
  if (entries <= 0) {
    return null;
  }

  let lineCount = 0;
  let cursor = 0;
  while (cursor <= rawText.length) {
    const nextNewline = rawText.indexOf("\n", cursor);
    if (nextNewline === -1) {
      if (cursor < rawText.length) {
        lineCount += 1;
        if (lineCount === entries) {
          return rawText;
        }
      }
      break;
    }

    if (nextNewline > cursor) {
      lineCount += 1;
      if (lineCount === entries) {
        return rawText.slice(0, nextNewline + 1);
      }
    }

    cursor = nextNewline + 1;
  }

  return null;
}

export function parseAnchorRecordLine(line: string, lineNumber: number): ParsedAnchorLineResult {
  const parsed = parseJsonRecordLine(line);
  if (parsed === null) {
    return {
      ok: false,
      issue: { line: lineNumber, reason: "anchor line is not valid JSON" },
    };
  }

  const { anchorId, timestamp, auditPath, entries, entryHash, fileSha256 } = parsed;

  if (isNonEmptyString(anchorId) === false) {
    return {
      ok: false,
      issue: { line: lineNumber, reason: "anchor record missing anchorId" },
    };
  }
  if (isNonEmptyString(timestamp) === false) {
    return {
      ok: false,
      issue: { line: lineNumber, reason: "anchor record missing timestamp" },
    };
  }
  if (isNonEmptyString(auditPath) === false) {
    return {
      ok: false,
      issue: { line: lineNumber, reason: "anchor record missing auditPath" },
    };
  }
  if (typeof entries !== "number" || !Number.isInteger(entries) || entries <= 0) {
    return {
      ok: false,
      issue: { line: lineNumber, reason: "anchor record entries is missing or invalid" },
    };
  }
  if (isSha256Hex(entryHash) === false) {
    return {
      ok: false,
      issue: { line: lineNumber, reason: "anchor record entryHash is missing or invalid" },
    };
  }
  if (isSha256Hex(fileSha256) === false) {
    return {
      ok: false,
      issue: { line: lineNumber, reason: "anchor record fileSha256 is missing or invalid" },
    };
  }

  return {
    ok: true,
    anchor: {
      anchorId,
      timestamp,
      auditPath,
      entries,
      entryHash,
      fileSha256,
    },
  };
}

export function selectStrongestMatchingAnchor(
  matchingAnchors: MatchingAnchorRecord[],
  issues: PolicyAuditChainIssue[],
): PolicyAuditAnchorRecord | null {
  if (matchingAnchors.length === 0) {
    return null;
  }

  let strongest = matchingAnchors[0];
  let strongestEntries = strongest.anchor.entries;
  const anchorsByEntries = new Map<number, MatchingAnchorRecord>([[strongestEntries, strongest]]);
  for (let i = 1; i < matchingAnchors.length; i += 1) {
    const current = matchingAnchors[i];
    const { anchor: currentAnchor, lineNumber: currentLineNumber } = current;
    const currentEntries = currentAnchor.entries;
    const previousEntries = matchingAnchors[i - 1].anchor.entries;

    const priorSameAnchor = anchorsByEntries.get(currentEntries)?.anchor;
    if (
      priorSameAnchor !== undefined &&
      (priorSameAnchor.entryHash !== currentAnchor.entryHash ||
        priorSameAnchor.fileSha256 !== currentAnchor.fileSha256)
    ) {
      issues.push({
        line: currentLineNumber,
        reason: `matching anchor entries ${currentEntries} disagree on hash evidence`,
      });
    } else if (priorSameAnchor === undefined) {
      anchorsByEntries.set(currentEntries, current);
    }

    if (currentEntries < previousEntries) {
      issues.push({
        line: currentLineNumber,
        reason: `matching anchor entries regress from ${previousEntries} to ${currentEntries}`,
      });
    }
    if (currentEntries >= strongestEntries) {
      strongest = current;
      strongestEntries = currentEntries;
    }
  }

  return strongest.anchor;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
