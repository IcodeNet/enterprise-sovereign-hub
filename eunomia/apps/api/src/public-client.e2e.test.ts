/**
 * The client package (@eunomia/client) against the real public API: the real
 * server on a real local port (127.0.0.1), a platform key from the in-memory
 * key store, and the partner flow of docs/public-api.md. Needs the client
 * built first (`pnpm -r build`), because the package's entry is dist/.
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { createEunomiaClient, EunomiaApiError } from "@eunomia/client";
import { MemoryPublicConversationStore } from "./platform/conversations.js";
import { MemoryCustomerGrantStore } from "./platform/customer-grants.js";
import { MemoryPlatformKeyStore, newPlatformKey } from "./platform/keys.js";

process.env.EUNOMIA_INSTALLATION = "brookfield";
const { buildApp } = await import("./server.js");
const { withTempDir } = await import("./shared/test-temp-dir.js");

/** A customer in the fictional Brookfield area, and a question the installation's FAQ answers. */
const CUSTOMER = "customer-001";
const BINS_QUESTION = "When is my bin collected?";

test("a partner's server runs a short flow through the client", async () => {
  await withTempDir("eunomia-client-e2e-", async (dir) => {
    const keys = new MemoryPlatformKeyStore();
    const { key, secret } = newPlatformKey({
      name: "client-e2e",
      scope: "runtime",
      partnerId: "client-e2e-partner",
      now: new Date().toISOString(),
    });
    await keys.insert(key);
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      logger: false,
      publicApi: {
        keys,
        publicConversations: new MemoryPublicConversationStore(),
        customerGrants: new MemoryCustomerGrantStore({ "client-e2e-partner": [CUSTOMER] }),
      },
    });
    try {
      const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
      assert.match(baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
      const client = createEunomiaClient({ baseUrl, platformKey: secret });

      const started = await client.startConversation({
        id: "client-e2e-1",
        customer_id: CUSTOMER,
        channel: "api",
      });
      assert.equal(started.status, "open");
      assert.equal(started.customer_id, CUSTOMER);

      const reply = await client.sendMessage("client-e2e-1", {
        id: "client-e2e-m1",
        body: BINS_QUESTION,
      });
      assert.equal(reply.intent, "faq");
      assert.equal(reply.last_customer_message_id, "client-e2e-m1");
      assert.ok(reply.body.length > 0);

      const read = await client.getConversation("client-e2e-1");
      assert.equal(read.turns.length, 1);
      assert.equal(read.turns[0]?.message, BINS_QUESTION);
      assert.equal(read.turns[0]?.reply, reply.body);

      const finished = await client.finishConversation("client-e2e-1");
      assert.equal(finished.status, "finished");

      // A wrong key comes back as the typed error, with the API's own code.
      const wrongKey = createEunomiaClient({ baseUrl, platformKey: "eu_pk_not-a-real-key" });
      await assert.rejects(wrongKey.getConversation("client-e2e-1"), (error) => {
        assert.ok(error instanceof EunomiaApiError);
        assert.equal(error.status, 401);
        assert.equal(error.code, "unauthenticated");
        assert.ok(!error.message.includes("not-a-real-key"));
        // The refusal's own trace id, to quote to support (issue #185).
        assert.match(error.requestId ?? "", /^[0-9a-f-]{36}$/);
        return true;
      });

      // An unknown conversation is a 404 in the same shape.
      await assert.rejects(client.getConversation("does-not-exist"), (error) => {
        assert.ok(error instanceof EunomiaApiError);
        assert.equal(error.status, 404);
        assert.equal(error.code, "not_found");
        return true;
      });
    } finally {
      await app.close();
    }
  });
});
