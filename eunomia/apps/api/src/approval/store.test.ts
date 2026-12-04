import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FileApprovalStore } from "./store.js";
import { withTempDir } from "../shared/test-temp-dir.js";

test("a missing approvals file reads as empty", async () => {
  await withTempDir("eunomia-approval-store-", async (dir) => {
    const store = new FileApprovalStore(join(dir, "approvals.json"));
    assert.deepEqual(await store.list(), []);
  });
});

test("a corrupt approvals file is surfaced, not read as empty", async () => {
  await withTempDir("eunomia-approval-store-", async (dir) => {
    const path = join(dir, "approvals.json");
    await writeFile(path, "{not valid json", "utf8");
    const store = new FileApprovalStore(path);
    await assert.rejects(() => store.list());
  });
});

test("a corrupt approvals file is left untouched so it can be repaired", async () => {
  await withTempDir("eunomia-approval-store-", async (dir) => {
    const path = join(dir, "approvals.json");
    const corrupt = "{not valid json";
    await writeFile(path, corrupt, "utf8");
    const store = new FileApprovalStore(path);
    await assert.rejects(() => store.list());
    assert.equal(await readFile(path, "utf8"), corrupt);
  });
});

test("an unreadable path (a directory) is surfaced, not read as empty", async () => {
  await withTempDir("eunomia-approval-store-", async (dir) => {
    const store = new FileApprovalStore(dir);
    await assert.rejects(() => store.list());
  });
});

test("a corrupt approvals file fails the request and is never overwritten", async () => {
  const { buildApp } = await import("../server.js");
  await withTempDir("eunomia-approval-store-", async (dir) => {
    const path = join(dir, "approvals.json");
    const corrupt = "{not valid json";
    await writeFile(path, corrupt, "utf8");

    const app = buildApp({ approvalStorePath: path });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/approvals/request",
        headers: { authorization: "Bearer demo-customer-001" },
        payload: { actionType: "run_projection_simulation", payload: { scenario: "base" } },
      });
      assert.equal(response.statusCode, 500);
      assert.equal(await readFile(path, "utf8"), corrupt);
    } finally {
      await app.close();
    }
  });
});
