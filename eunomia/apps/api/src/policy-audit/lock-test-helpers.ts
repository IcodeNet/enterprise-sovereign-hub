import { utimes, writeFile } from "node:fs/promises";

interface PolicyAuditLockMetadata {
  ownerToken: string;
  pid: number;
  createdAt: string;
}

export async function writeHeldPolicyAuditLock(lockPath: string): Promise<void> {
  await writeFile(lockPath, "locked", "utf8");
}

export async function writePolicyAuditLockMetadata(
  lockPath: string,
  metadata: PolicyAuditLockMetadata,
): Promise<void> {
  await writeFile(lockPath, JSON.stringify(metadata), "utf8");
}

export async function markPolicyAuditLockAsStale(
  lockPath: string,
  staleAgeMs = 120_000,
): Promise<void> {
  const staleTime = new Date(Date.now() - staleAgeMs);
  await utimes(lockPath, staleTime, staleTime);
}
