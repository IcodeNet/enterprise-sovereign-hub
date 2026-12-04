import { appendFile, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dirname } from "node:path";

import type {
  PolicyAuditAnchorRecord,
  PolicyAuditAnchorVerificationResult,
  PolicyAuditChainIssue,
  PolicyAuditChainVerificationResult,
  PolicyAuditMigrationResult,
  PolicyAuditRecord,
  PolicyAuditStore,
  PolicyAuditStoredRecord,
} from "./contracts.js";
import { isEnoentError } from "../shared/node-error.js";
import {
  canonicalizeAnchorAuditPath,
  canonicalizeAnchorAuditPathOrCollectIssue,
  pathsReferenceSameFile,
  readAnchoredPrefixFromRawText,
  parseAnchorRecordLine,
  selectStrongestMatchingAnchor,
  type MatchingAnchorRecord,
} from "./anchor-verification-helpers.js";
import {
  computePolicyAuditEntryHash,
  extractPolicyAuditEntryHash,
  hasPolicyAuditHashLinkMetadataKeys,
  parseJsonRecordLine,
  readNonEmptyJsonlLines,
  readNonEmptyJsonlLinesFromFile,
  recomputeStoredPolicyAuditEntryHash,
  validatePolicyAuditChainLinkMetadata,
} from "./chain-helpers.js";
import {
  DEFAULT_POLICY_AUDIT_LOCK_RETRY_DELAY_MS,
  DEFAULT_POLICY_AUDIT_LOCK_TIMEOUT_MS,
  DEFAULT_POLICY_AUDIT_STALE_LOCK_MS,
  withPolicyAuditFileLock,
  type PolicyAuditFileLockOptions,
} from "./lock.js";
export {
  POLICY_AUDIT_CONTROL_CATEGORY_VALUES,
  POLICY_AUDIT_INCIDENT_TAXONOMY_VALUES,
  type PolicyAuditAnchorRecord,
  type PolicyAuditAnchorVerificationResult,
  type PolicyAuditChainIssue,
  type PolicyAuditChainVerificationResult,
  type PolicyAuditControlCategory,
  type PolicyAuditIncidentTaxonomy,
  type PolicyAuditMigrationResult,
  type PolicyAuditOutcome,
  type PolicyAuditRecord,
  type PolicyAuditStore,
  type PolicyAuditStoredRecord,
} from "./contracts.js";

interface PolicyAuditMigrationOptions {
  backupPath?: string;
  createBackup?: boolean;
  lockTimeoutMs?: number;
  lockRetryDelayMs?: number;
  staleLockMs?: number;
}

interface PolicyAuditChainVerificationOptions {
  allowMissing?: boolean;
}

type JsonlPolicyAuditStoreOptions = PolicyAuditFileLockOptions;

export class JsonlPolicyAuditStore implements PolicyAuditStore {
  private readonly lockTimeoutMs: number;
  private readonly lockRetryDelayMs: number;
  private readonly staleLockMs: number;

  public constructor(
    private readonly path: string,
    options: JsonlPolicyAuditStoreOptions = {},
  ) {
    const {
      lockTimeoutMs = DEFAULT_POLICY_AUDIT_LOCK_TIMEOUT_MS,
      lockRetryDelayMs = DEFAULT_POLICY_AUDIT_LOCK_RETRY_DELAY_MS,
      staleLockMs = DEFAULT_POLICY_AUDIT_STALE_LOCK_MS,
    } = options;
    this.lockTimeoutMs = lockTimeoutMs;
    this.lockRetryDelayMs = lockRetryDelayMs;
    this.staleLockMs = staleLockMs;
  }

  public async append(record: PolicyAuditRecord): Promise<PolicyAuditStoredRecord> {
    await mkdir(dirname(this.path), { recursive: true });
    return withPolicyAuditFileLock(
      this.path,
      {
        lockTimeoutMs: this.lockTimeoutMs,
        lockRetryDelayMs: this.lockRetryDelayMs,
        staleLockMs: this.staleLockMs,
      },
      async () => {
        const previousEntryHash = await this.readLastEntryHash();
        const entryHash = computePolicyAuditEntryHash(record, previousEntryHash);
        const stored: PolicyAuditStoredRecord = { ...record, previousEntryHash, entryHash };
        await appendFile(this.path, `${JSON.stringify(stored)}\n`, "utf8");
        return stored;
      },
    );
  }

  private async readLastEntryHash(): Promise<string | null> {
    let lines: string[];
    try {
      lines = await readNonEmptyJsonlLinesFromFile(this.path);
    } catch (error: unknown) {
      if (isEnoentError(error) === false) {
        throw error;
      }
      return null;
    }
    if (lines.length === 0) {
      return null;
    }

    const parsedTail = parseJsonRecordLine(lines[lines.length - 1]);
    if (parsedTail === null) {
      throw new Error("policy audit log tail is not valid JSON");
    }
    const entryHash = extractPolicyAuditEntryHash(parsedTail);
    if (entryHash === null) {
      throw new Error("policy audit log tail missing entryHash");
    }
    return entryHash;
  }
}

export async function verifyPolicyAuditChain(
  path: string,
  options: PolicyAuditChainVerificationOptions = {},
): Promise<PolicyAuditChainVerificationResult> {
  let lines: string[];
  try {
    lines = await readNonEmptyJsonlLinesFromFile(path);
  } catch (error: unknown) {
    if (isEnoentError(error) === false) {
      throw error;
    }
    return options.allowMissing
      ? { ok: true, entries: 0, issues: [] }
      : {
          ok: false,
          entries: 0,
          issues: [{ line: 0, reason: "audit file missing" }],
        };
  }

  const issues: PolicyAuditChainIssue[] = [];
  let previousEntryHash: string | null = null;

  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    const parsed = parseJsonRecordLine(line);
    if (parsed === null) {
      issues.push({ line: lineNumber, reason: "line is not valid JSON" });
      return;
    }

    const metadata = validatePolicyAuditChainLinkMetadata(parsed, index, previousEntryHash);
    if (metadata.ok === false) {
      issues.push({ line: lineNumber, reason: metadata.reason });
      return;
    }

    if (recomputeStoredPolicyAuditEntryHash(parsed) !== metadata.entryHash) {
      issues.push({ line: lineNumber, reason: "entryHash does not match record content" });
    }

    previousEntryHash = metadata.entryHash;
  });

  return {
    ok: issues.length === 0,
    entries: lines.length,
    issues,
  };
}

export async function writePolicyAuditAnchor(
  path: string,
  anchorPath: string,
): Promise<PolicyAuditAnchorRecord> {
  const { ok, entries } = await verifyPolicyAuditChain(path);
  if (ok === false || entries === 0) {
    throw new Error("policy audit anchor write requires a non-empty valid chain");
  }

  const text = await readFile(path, "utf8");
  const lines = readNonEmptyJsonlLines(text);
  const parsedTail = parseJsonRecordLine(lines[lines.length - 1]);
  if (parsedTail === null) {
    throw new Error("policy audit anchor write failed: latest line is not valid JSON");
  }
  const entryHash = extractPolicyAuditEntryHash(parsedTail);
  if (entryHash === null) {
    throw new Error("policy audit anchor write failed: latest entryHash is missing or invalid");
  }

  const anchor: PolicyAuditAnchorRecord = {
    anchorId: randomUUID(),
    timestamp: new Date().toISOString(),
    auditPath: await canonicalizeAnchorAuditPath(path),
    entries: lines.length,
    entryHash,
    fileSha256: createHash("sha256").update(text).digest("hex"),
  };

  await mkdir(dirname(anchorPath), { recursive: true });
  await withPolicyAuditFileLock(anchorPath, {}, () =>
    appendFile(anchorPath, `${JSON.stringify(anchor)}\n`, "utf8"),
  );

  return anchor;
}

export async function verifyPolicyAuditAgainstLatestAnchor(
  path: string,
  anchorPath: string,
): Promise<PolicyAuditAnchorVerificationResult> {
  const { entries, issues: verificationIssues } = await verifyPolicyAuditChain(path);
  const issues = [...verificationIssues];
  const canonicalAuditPath = await canonicalizeAnchorAuditPathOrCollectIssue(
    path,
    0,
    "audit path canonicalization failed",
    issues,
  );

  let anchorLines: string[];
  try {
    anchorLines = await readNonEmptyJsonlLinesFromFile(anchorPath);
  } catch (error: unknown) {
    if (isEnoentError(error) === false) {
      throw error;
    }
    return {
      ok: false,
      entries,
      anchoredEntries: 0,
      anchoredEntryHash: "",
      issues: [...issues, { line: 0, reason: "anchor file missing" }],
    };
  }

  const matchingAnchors: MatchingAnchorRecord[] = [];
  for (let i = 0; i < anchorLines.length; i += 1) {
    const parsedAnchor = parseAnchorRecordLine(anchorLines[i], i + 1);
    if (parsedAnchor.ok === false) {
      issues.push(parsedAnchor.issue);
      continue;
    }
    const { anchor } = parsedAnchor;

    const canonicalAnchorPath = await canonicalizeAnchorAuditPathOrCollectIssue(
      anchor.auditPath,
      i + 1,
      "anchor record auditPath canonicalization failed",
      issues,
    );
    if (canonicalAnchorPath === null) {
      continue;
    }

    if (
      canonicalAuditPath !== null &&
      (canonicalAnchorPath === canonicalAuditPath ||
        (await pathsReferenceSameFile(canonicalAnchorPath, canonicalAuditPath)))
    ) {
      matchingAnchors.push({
        lineNumber: i + 1,
        anchor: {
          ...anchor,
          auditPath: canonicalAnchorPath,
        },
      });
    }
  }

  const strongestAnchor = selectStrongestMatchingAnchor(matchingAnchors, issues);

  if (strongestAnchor === null) {
    return {
      ok: false,
      entries,
      anchoredEntries: 0,
      anchoredEntryHash: "",
      issues: [...issues, { line: 0, reason: "no anchor record for audit path" }],
    };
  }

  const {
    entries: anchoredEntries,
    entryHash: anchoredEntryHash,
    fileSha256: anchoredFileSha256,
  } = strongestAnchor;

  if (entries < anchoredEntries) {
    issues.push({ line: 0, reason: "audit entries are fewer than anchored entries" });
    return {
      ok: false,
      entries,
      anchoredEntries,
      anchoredEntryHash,
      issues,
    };
  }

  const text = await readFile(path, "utf8");
  const anchoredLine = readNonEmptyJsonlLines(text)[anchoredEntries - 1];
  if (anchoredLine === undefined) {
    issues.push({ line: 0, reason: "anchored line does not exist in audit file" });
  } else {
    const parsedAnchoredLine = parseJsonRecordLine(anchoredLine);
    if (parsedAnchoredLine === null) {
      issues.push({ line: anchoredEntries, reason: "anchored line is not valid JSON" });
    } else if (extractPolicyAuditEntryHash(parsedAnchoredLine) !== anchoredEntryHash) {
      issues.push({
        line: anchoredEntries,
        reason: "anchored entryHash does not match audit file",
      });
    }
  }

  const anchoredPrefix = readAnchoredPrefixFromRawText(text, anchoredEntries);
  if (anchoredPrefix === null) {
    issues.push({
      line: anchoredEntries,
      reason: "anchored audit prefix does not exist in audit file",
    });
  } else if (createHash("sha256").update(anchoredPrefix).digest("hex") !== anchoredFileSha256) {
    issues.push({
      line: anchoredEntries,
      reason: "anchored fileSha256 does not match anchored audit prefix",
    });
  }

  return {
    ok: issues.length === 0,
    entries,
    anchoredEntries,
    anchoredEntryHash,
    issues,
  };
}

export async function migrateLegacyPolicyAuditChain(
  path: string,
  options: PolicyAuditMigrationOptions = {},
): Promise<PolicyAuditMigrationResult> {
  return withPolicyAuditFileLock(
    path,
    {
      lockTimeoutMs: options.lockTimeoutMs,
      lockRetryDelayMs: options.lockRetryDelayMs,
      staleLockMs: options.staleLockMs,
    },
    async () => {
      const lines = await readNonEmptyJsonlLinesFromFile(path);

      if (lines.length === 0) {
        return { entries: 0, migratedEntries: 0, backupPath: null };
      }

      let previousEntryHash: string | null = null;
      let migratedEntries = 0;
      const migratedLines = lines.map((line, index) => {
        const lineNumber = index + 1;
        const parsed = parseJsonRecordLine(line);
        if (parsed === null) {
          throw new Error(`policy audit migration failed: line ${lineNumber} is not valid JSON`);
        }

        if (hasPolicyAuditHashLinkMetadataKeys(parsed)) {
          const metadata = validatePolicyAuditChainLinkMetadata(parsed, index, previousEntryHash);
          if (metadata.ok === false) {
            const reason =
              metadata.reason === "entryHash is missing or not a sha256 hex string"
                ? "existing entryHash is missing or not a sha256 hex string"
                : metadata.reason;
            throw new Error(`policy audit migration failed: line ${lineNumber} ${reason}`);
          }

          const recomputedHash = recomputeStoredPolicyAuditEntryHash(parsed);
          if (recomputedHash !== metadata.entryHash) {
            throw new Error(
              `policy audit migration failed: line ${lineNumber} existing entryHash does not match content`,
            );
          }

          previousEntryHash = metadata.entryHash;
          return line;
        }

        migratedEntries += 1;
        const recordForHash = { ...parsed };
        delete recordForHash.entryHash;
        delete recordForHash.previousEntryHash;

        const entryHash = computePolicyAuditEntryHash(recordForHash, previousEntryHash);

        const migrated = {
          ...recordForHash,
          previousEntryHash,
          entryHash,
        };
        previousEntryHash = entryHash;

        return JSON.stringify(migrated);
      });

      if (migratedEntries === 0) {
        return { entries: lines.length, migratedEntries: 0, backupPath: null };
      }

      const backupPath =
        options.createBackup !== false
          ? (options.backupPath ??
            `${path}.legacy-backup-${new Date().toISOString().replaceAll(":", "-")}.jsonl`)
          : null;

      if (backupPath !== null) {
        await copyFile(path, backupPath);
      }

      await writeFile(path, `${migratedLines.join("\n")}\n`, "utf8");

      return {
        entries: lines.length,
        migratedEntries,
        backupPath,
      };
    },
  );
}
