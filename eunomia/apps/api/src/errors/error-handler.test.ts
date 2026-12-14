/**
 * Design review section 2: anything that escapes a route is answered from the
 * error catalogue (internal), never with the internal error message. The
 * review left it unverified whether Fastify's default 500 body echoes the
 * message; this test answers it.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import { markPlatformKeyCheck } from "../auth/sign-in-check.js";
import { withTempDir } from "../shared/test-temp-dir.js";

test("an error escaping a route never echoes its internal message", async () => {
  await withTempDir("eunomia-error-handler-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "a.json"),
      challengeStorePath: join(dir, "c.json"),
      traceStorePath: join(dir, "t.json"),
      policyAuditPath: join(dir, "p.jsonl"),
    });
    // The server refuses routes with no sign-in check, and a person's routes with no role
    // decision; a key-style check (no person, so no role) that lets everyone through will do.
    app.get(
      "/test-only/boom",
      { preHandler: markPlatformKeyCheck(async () => undefined) },
      async () => {
        throw new Error("connection string postgres://admin:hunter2@db");
      },
    );
    try {
      const response = await app.inject({ method: "GET", url: "/test-only/boom" });
      assert.equal(response.statusCode, 500);
      assert.doesNotMatch(response.body, /hunter2|postgres:\/\//);
      const body = response.json() as { errorClass?: string; reply?: string };
      assert.equal(body.errorClass, "internal");
      assert.equal(body.reply, "Something went wrong on our side. Nothing has changed.");

      const badJson = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001", "content-type": "application/json" },
        payload: "{not json",
      });
      assert.equal(badJson.statusCode, 400);
      assert.equal((badJson.json() as { errorClass?: string }).errorClass, "input_invalid");
    } finally {
      await app.close();
    }
  });
});
