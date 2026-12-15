import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import process from "node:process";
import type { PostgresPolicyAuditStore } from "./postgres-policy-audit-store.js";

/**
 * Checks for the policy audit log when it is kept in PostgreSQL (with
 * EUNOMIA_DATABASE_URL set). The file-log commands (policy-audit:verify,
 * policy-audit:anchor, policy-audit:verify-anchor) only read the file.
 *
 * - verify: walks the chain and names the first broken entry.
 * - anchor: appends the chain's head (entries and newest hash) to an anchor
 *   file. Keep that file where anyone who can change the database can't reach it.
 * - verify-anchor: verify, then checks the latest anchor still matches, which
 *   catches a log rewritten with recomputed hashes, or one cut short.
 */
export type DatabaseAuditCommand = "verify" | "anchor" | "verify-anchor";

export const DEFAULT_POLICY_AUDIT_DB_ANCHOR_PATH = "data/policy-audit-db.anchor.jsonl";

export interface DatabaseAuditAnchor {
  anchorId: string;
  timestamp: string;
  source: "postgres";
  entries: number;
  entryHash: string | null;
}

export function resolveDatabaseAnchorPath(pathArg?: string): string {
  return resolve(
    pathArg ??
      process.env.EUNOMIA_POLICY_AUDIT_DB_ANCHOR_PATH ??
      DEFAULT_POLICY_AUDIT_DB_ANCHOR_PATH,
  );
}

async function latestAnchor(anchorPath: string): Promise<DatabaseAuditAnchor | null> {
  let text: string;
  try {
    text = await readFile(anchorPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const last = lines.at(-1);
  if (last === undefined) return null;
  const parsed = JSON.parse(last) as Partial<DatabaseAuditAnchor>;
  const entries = parsed.entries;
  const validCount = typeof entries === "number" && Number.isInteger(entries) && entries >= 0;
  // An empty log has no newest hash; any other count must come with one.
  const validHash =
    validCount &&
    (entries === 0 ? parsed.entryHash === null : typeof parsed.entryHash === "string");
  if (parsed.source !== "postgres" || !validCount || !validHash) {
    throw new Error(`the latest line of ${anchorPath} is not a valid database anchor`);
  }
  return parsed as DatabaseAuditAnchor;
}

export async function runDatabaseAuditCommand(
  command: DatabaseAuditCommand,
  options: { store: PostgresPolicyAuditStore; anchorPath: string; now?: () => Date },
): Promise<{ payload: Record<string, unknown>; ok: boolean }> {
  const { store, anchorPath } = options;
  if (command === "verify") {
    const result = await store.verify();
    return { payload: { source: "postgres", ...result }, ok: result.brokenAt === null };
  }
  if (command === "anchor") {
    const { brokenAt, ...head } = await store.anchor();
    if (brokenAt !== null) {
      return {
        payload: {
          source: "postgres",
          entries: head.entries,
          brokenAt,
          reason: "the chain is broken; no anchor written",
        },
        ok: false,
      };
    }
    const anchor: DatabaseAuditAnchor = {
      anchorId: randomUUID(),
      timestamp: (options.now ?? (() => new Date()))().toISOString(),
      source: "postgres",
      ...head,
    };
    await mkdir(dirname(anchorPath), { recursive: true });
    await appendFile(anchorPath, `${JSON.stringify(anchor)}\n`, "utf8");
    return { payload: { anchorPath, anchor }, ok: true };
  }
  const anchor = await latestAnchor(anchorPath);
  if (anchor === null) {
    return {
      payload: {
        source: "postgres",
        anchorPath,
        reason: "no anchor yet: run the anchor command first",
      },
      ok: false,
    };
  }
  const result = await store.verifyAgainstAnchor(anchor);
  return {
    payload: { source: "postgres", anchorPath, anchorId: anchor.anchorId, ...result },
    ok: result.ok,
  };
}
