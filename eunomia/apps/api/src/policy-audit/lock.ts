import { open, readFile, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";

import { isEexistError, isEnoentError, isEpermError } from "../shared/node-error.js";
import { sleep } from "../shared/sleep.js";

export interface PolicyAuditFileLockOptions {
  lockTimeoutMs?: number;
  lockRetryDelayMs?: number;
  staleLockMs?: number;
}

interface LockMetadata {
  ownerToken: string;
  pid: number;
  createdAt: string;
}

export const DEFAULT_POLICY_AUDIT_LOCK_TIMEOUT_MS = 3000;
export const DEFAULT_POLICY_AUDIT_LOCK_RETRY_DELAY_MS = 20;
export const DEFAULT_POLICY_AUDIT_STALE_LOCK_MS = 15000;

export async function withPolicyAuditFileLock<T>(
  path: string,
  options: PolicyAuditFileLockOptions,
  operation: () => Promise<T>,
): Promise<T> {
  const lockPath = `${path}.lock`;
  const {
    lockTimeoutMs = DEFAULT_POLICY_AUDIT_LOCK_TIMEOUT_MS,
    lockRetryDelayMs = DEFAULT_POLICY_AUDIT_LOCK_RETRY_DELAY_MS,
    staleLockMs = DEFAULT_POLICY_AUDIT_STALE_LOCK_MS,
  } = options;
  const deadline = Date.now() + lockTimeoutMs;
  const ownerToken = randomUUID();

  while (true) {
    try {
      const lockHandle = await open(lockPath, "wx");
      try {
        await lockHandle.writeFile(
          JSON.stringify({
            ownerToken,
            pid: process.pid,
            createdAt: new Date().toISOString(),
          }),
          "utf8",
        );
        return await operation();
      } finally {
        await lockHandle.close();
        await releaseLock(lockPath, ownerToken);
      }
    } catch (error: unknown) {
      if (isEexistError(error) === false) {
        throw error;
      }

      if (Date.now() >= deadline) {
        throw new Error("policy audit lock timeout", { cause: error });
      }

      await cleanupStaleLock(lockPath, staleLockMs);
      await sleep(lockRetryDelayMs);
    }
  }
}

async function releaseLock(lockPath: string, ownerToken: string): Promise<void> {
  if ((await readLockMetadata(lockPath))?.ownerToken === ownerToken) {
    await rm(lockPath, { force: true });
  }
}

async function cleanupStaleLock(lockPath: string, staleLockMs: number): Promise<void> {
  let lockMtimeMs: number;
  try {
    lockMtimeMs = (await stat(lockPath)).mtimeMs;
  } catch (error: unknown) {
    if (isEnoentError(error) === false) {
      throw error;
    }
    return;
  }

  if (Date.now() - lockMtimeMs <= staleLockMs) {
    return;
  }

  const lockPid = (await readLockMetadata(lockPath))?.pid;
  if (lockPid !== undefined && isProcessAlive(lockPid)) {
    return;
  }

  await rm(lockPath, { force: true });
}

async function readLockMetadata(lockPath: string): Promise<LockMetadata | null> {
  let text: string;
  try {
    text = await readFile(lockPath, "utf8");
  } catch (error: unknown) {
    if (isEnoentError(error) === false) {
      throw error;
    }
    return null;
  }

  let parsedMetadata: Record<string, unknown>;
  try {
    parsedMetadata = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  const { ownerToken, createdAt, pid } = parsedMetadata;

  if (typeof ownerToken !== "string" || typeof createdAt !== "string") {
    return null;
  }
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
    return null;
  }

  return { ownerToken, createdAt, pid };
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return isEpermError(error);
  }
}
