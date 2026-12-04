/**
 * Design review section 4: /health says the process is up; /ready says it can
 * serve turns safely. A fail-closed dependency (the audit store) that is not
 * usable makes /ready fail while /health still passes.
 */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import { withTempDir } from "./test-temp-dir.js";

function appWith(dir: string, policyAuditPath: string) {
  return buildApp({
    approvalStorePath: join(dir, "a.json"),
    challengeStorePath: join(dir, "c.json"),
    traceStorePath: join(dir, "t.json"),
    policyAuditPath,
  });
}

test("ready when every dependency is usable", async () => {
  await withTempDir("eunomia-ready-", async (dir) => {
    const app = appWith(dir, join(dir, "p.jsonl"));
    try {
      const ready = await app.inject({ method: "GET", url: "/ready" });
      assert.equal(ready.statusCode, 200);
      const body = ready.json() as { ready: boolean; checks: Record<string, string> };
      assert.equal(body.ready, true);
      assert.equal(body.checks.auditStore, "ok");
    } finally {
      await app.close();
    }
  });
});

test("audit store not usable: /ready fails, /health still passes", async () => {
  await withTempDir("eunomia-ready-", async (dir) => {
    const auditPath = join(dir, "audit-is-a-folder");
    await mkdir(auditPath);
    const app = appWith(dir, auditPath);
    try {
      const ready = await app.inject({ method: "GET", url: "/ready" });
      assert.equal(ready.statusCode, 503);
      const body = ready.json() as { ready: boolean; checks: Record<string, string> };
      assert.equal(body.ready, false);
      assert.notEqual(body.checks.auditStore, "ok");
      assert.equal((await app.inject({ method: "GET", url: "/health" })).statusCode, 200);
    } finally {
      await app.close();
    }
  });
});
