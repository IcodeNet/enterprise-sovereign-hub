/**
 * Design review section 4: a maintenance switch read per request. While it
 * is on, customer turns get 503 maintenance with Retry-After; reviewer routes
 * stay open so approvals can still be decided.
 */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import { withTempDir } from "./test-temp-dir.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";

test("maintenance on: chat gets 503 with Retry-After; a reviewer can still decide an approval", async () => {
  await withTempDir("eunomia-maintenance-", async (dir) => {
    const maintenanceFile = join(dir, "maintenance.json");
    const app = buildApp({
      approvalStorePath: join(dir, "a.json"),
      challengeStorePath: join(dir, "c.json"),
      traceStorePath: join(dir, "t.json"),
      policyAuditPath: join(dir, "p.jsonl"),
      maintenanceFile,
    });
    const chat = (message: string) =>
      app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001" },
        payload: { message },
      });
    try {
      // Before maintenance: create a pending approval to decide during it.
      const pending = await chat("run a projection simulation");
      const { approvalId } = pending.json() as { approvalId: string };

      // Switch on, read per request: no restart needed.
      const until = new Date(Date.now() + 10 * 60_000).toISOString();
      await writeFile(maintenanceFile, JSON.stringify({ until }));

      const blocked = await chat("what is my balance?");
      assert.equal(blocked.statusCode, 503);
      const retryAfter = Number(blocked.headers["retry-after"]);
      assert.ok(retryAfter > 500 && retryAfter <= 600, `retry-after ${retryAfter}`);
      const body = blocked.json() as { errorClass: string; reply: string };
      assert.equal(body.errorClass, "maintenance");
      assert.match(body.reply, /planned maintenance/);

      const decision = await app.inject({
        method: "POST",
        url: `/v1/approvals/${approvalId}/decision`,
        headers: { authorization: "Bearer demo-reviewer-001" },
        payload: { decision: "rejected" },
      });
      assert.equal(decision.statusCode, 200, "reviewer routes stay open");

      // Switch off: turns work again.
      await writeFile(
        maintenanceFile,
        JSON.stringify({ until: new Date(Date.now() - 1).toISOString() }),
      );
      assert.equal((await chat("what is my balance?")).statusCode, 200);
    } finally {
      await app.close();
    }
  });
});

test("the switch fails closed: a file that exists but cannot be read or parsed means maintenance", async () => {
  const { readMaintenance } = await import("./maintenance.js");
  await withTempDir("eunomia-maintenance-file-", async (dir) => {
    assert.deepEqual(await readMaintenance(join(dir, "missing.json")), { on: false });
    const invalid = join(dir, "invalid.json");
    await writeFile(invalid, "{ until: tomorrow");
    assert.equal((await readMaintenance(invalid)).on, true);
    // A directory where the file should be cannot be read either.
    assert.equal((await readMaintenance(dir)).on, true);
  });
});

/**
 * Found 2026-11-04: the maintenance 503 was sent before CORS ran, so a
 * browser on another origin blocked it and the customer saw a network
 * failure instead of the maintenance message. It must carry CORS, and
 * expose Retry-After so the page can say when Eunomia is back.
 */
test("the maintenance reply reaches a browser on another origin, with the time it ends", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "eunomia-maintenance-cors-"));
  const file = join(dir, "maintenance.json");
  await writeFile(file, JSON.stringify({ until: new Date(Date.now() + 3_600_000).toISOString() }));
  const app = buildApp({
    approvalStorePath: join(dir, "approvals.json"),
    challengeStorePath: join(dir, "challenges.json"),
    traceStorePath: join(dir, "traces.json"),
    policyAuditPath: join(dir, "policy-audit.jsonl"),
    maintenanceFile: file,
    logger: false,
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat",
      headers: { authorization: "Bearer demo-customer-001", origin: "http://localhost:3000" },
      payload: { message: "hi" },
    });
    assert.equal(response.statusCode, 503);
    assert.equal(response.headers["access-control-allow-origin"], "http://localhost:3000");
    assert.match(String(response.headers["access-control-expose-headers"]), /retry-after/i);
    assert.ok(Number(response.headers["retry-after"]) > 3_500);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
