/**
 * Design review sections 2 and 17: a per-customer rate limit. Over the limit
 * a customer gets 429 rate_limited with Retry-After and the catalogue's
 * wording; other customers are unaffected.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import { withTempDir } from "./test-temp-dir.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";

test("over the per-customer limit: 429 with Retry-After; another customer is unaffected", async () => {
  await withTempDir("eunomia-rate-limit-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "a.json"),
      challengeStorePath: join(dir, "c.json"),
      traceStorePath: join(dir, "t.json"),
      policyAuditPath: join(dir, "p.jsonl"),
      rateLimit: { maxPerWindow: 2, windowMs: 60_000 },
    });
    const send = (token: string) =>
      app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: `Bearer ${token}` },
        payload: { message: "what is my balance?" },
      });
    try {
      assert.equal((await send("demo-customer-001")).statusCode, 200);
      assert.equal((await send("demo-customer-001")).statusCode, 200);
      const limited = await send("demo-customer-001");
      assert.equal(limited.statusCode, 429);
      assert.ok(Number(limited.headers["retry-after"]) > 0);
      const body = limited.json() as { errorClass: string; reply: string; retryable: boolean };
      assert.equal(body.errorClass, "rate_limited");
      assert.equal(body.reply, "You're sending messages quickly. Please wait a moment.");
      assert.equal(body.retryable, true);
      assert.equal((await send("demo-customer-002")).statusCode, 200);
    } finally {
      await app.close();
    }
  });
});
