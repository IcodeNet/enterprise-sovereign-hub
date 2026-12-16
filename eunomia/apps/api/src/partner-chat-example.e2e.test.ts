/**
 * The partner example (examples/partner-chat) against the real public API,
 * so the example cannot fall behind the API or the client (E12, doc 22,
 * item 7). The server starts the same way as in public-client.e2e.test.ts:
 * the real app on 127.0.0.1, a platform key and a grant in memory stores, no
 * database (EUNOMIA_DATABASE_URL is unset here) and no model (the reply is written by fixed rules, so it is free
 * and the same every time). The example then runs as its own Node.js process,
 * exactly as a partner would run it, and its printed output is checked.
 *
 * The first message is answered with the API's own "Try again shortly." 503
 * (with `Retry-After: 1`), so the example's wait-and-retry path runs too.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { MemoryPublicConversationStore } from "./platform/conversations.js";
import { MemoryCustomerGrantStore } from "./platform/customer-grants.js";
import { MemoryPlatformKeyStore, newPlatformKey } from "./platform/keys.js";

// The default installation (savings), which answers the example's question.
delete process.env.EUNOMIA_INSTALLATION;
// No database, even where `pnpm test` has one: with a database the app would
// take the shared "API server running" lock, and a database restart would turn
// every partner route into a 503. The memory stores below are all it needs.
delete process.env.EUNOMIA_DATABASE_URL;
const { buildApp } = await import("./server.js");
const { withTempDir } = await import("./shared/test-temp-dir.js");

const run = promisify(execFile);
const EXAMPLE_DIR = fileURLToPath(new URL("../../../examples/partner-chat/", import.meta.url));
/** The example's own demo values (examples/partner-chat/src/main.ts). */
const CUSTOMER = "customer-001";
const CONVERSATION = "conv-example-partner-chat";
const PARTNER = "example-partner";

test("the partner example makes a chat call, prints the trace id and waits for Retry-After", async () => {
  await withTempDir("eunomia-partner-example-", async (dir) => {
    const keys = new MemoryPlatformKeyStore();
    const { key, secret } = newPlatformKey({
      name: "partner-example",
      scope: "runtime",
      partnerId: PARTNER,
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
        customerGrants: new MemoryCustomerGrantStore({ [PARTNER]: [CUSTOMER] }),
      },
    });
    // "Try again later" once: the first message gets the 503 the API sends
    // while it cannot serve (routes/public-api.ts), with a one-second wait.
    let messageCalls = 0;
    app.addHook("onRequest", async (request, reply) => {
      if (request.method !== "POST" || !request.url.endsWith("/messages")) return;
      messageCalls += 1;
      if (messageCalls > 1) return;
      return reply
        .status(503)
        .header("retry-after", "1")
        .send({ code: "unavailable", message: "Try again shortly.", details: { retryable: true } });
    });
    try {
      const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
      const started = Date.now();
      const { stdout } = await run(process.execPath, ["--import", "tsx", "src/main.ts"], {
        cwd: EXAMPLE_DIR,
        env: { ...process.env, EUNOMIA_URL: baseUrl, EUNOMIA_PLATFORM_KEY: secret },
        timeout: 30_000,
      });
      const elapsedMs = Date.now() - started;

      // It saw the 503, waited the second Retry-After asked for, then sent the same message again.
      assert.match(stdout, /try again later: 503 unavailable; waiting 1 s \(Retry-After\)/);
      assert.equal(messageCalls, 2);
      assert.ok(elapsedMs >= 1000, `the example waited only ${elapsedMs} ms`);

      // The chat call was answered, and the example printed the reply's own trace id.
      assert.match(stdout, /^outcome: reply_served \| intent: products$/m);
      const printed = /^trace id: (\S+)$/m.exec(stdout)?.[1];
      assert.ok(printed, `no trace id in the example's output:\n${stdout}`);
      const read = await app.inject({
        method: "GET",
        url: `/public/v1/conversations/${CONVERSATION}`,
        headers: { authorization: `Bearer ${secret}` },
      });
      assert.equal(read.statusCode, 200);
      const turns = (read.json() as { turns: { trace_id: string }[] }).turns;
      assert.equal(turns.length, 1);
      assert.equal(turns[0]?.trace_id, printed);
    } finally {
      await app.close();
    }
  });
});
