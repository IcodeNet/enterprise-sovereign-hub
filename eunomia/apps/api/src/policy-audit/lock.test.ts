import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { withPolicyAuditFileLock } from "./lock.js";
import {
  markPolicyAuditLockAsStale,
  writeHeldPolicyAuditLock,
  writePolicyAuditLockMetadata,
} from "./lock-test-helpers.js";
import { assertPolicyAuditRejectsLockTimeout } from "./test-fixtures.js";
import { withTempDir } from "../shared/test-temp-dir.js";

test("policy-audit lock times out when lock file is held", async () => {
  await withTempDir("eunomia-policy-lock-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const lockPath = `${path}.lock`;
    await writeHeldPolicyAuditLock(lockPath);

    await assertPolicyAuditRejectsLockTimeout(() =>
      withPolicyAuditFileLock(
        path,
        {
          lockTimeoutMs: 60,
          lockRetryDelayMs: 10,
          staleLockMs: 60_000,
        },
        async () => "unreachable",
      ),
    );
  });
});

test("policy-audit lock clears stale lock from dead pid and proceeds", async () => {
  await withTempDir("eunomia-policy-lock-", async (dir) => {
    const path = join(dir, "policy-audit.jsonl");
    const lockPath = `${path}.lock`;
    const staleMetadata = {
      ownerToken: "stale-owner",
      pid: 999_999_999,
      createdAt: new Date(0).toISOString(),
    };
    await writePolicyAuditLockMetadata(lockPath, staleMetadata);
    await markPolicyAuditLockAsStale(lockPath);

    let ran = 0;
    const value = await withPolicyAuditFileLock(
      path,
      {
        lockTimeoutMs: 200,
        lockRetryDelayMs: 10,
        staleLockMs: 50,
      },
      async () => {
        ran += 1;
        return "ok";
      },
    );

    assert.equal(value, "ok");
    assert.equal(ran, 1);
  });
});
