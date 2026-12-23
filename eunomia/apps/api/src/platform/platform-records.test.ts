/**
 * Platform records end to end (docs/platform-tools.md, steps 4 and 5): the
 * real server, Brookfield's own tools.json, signed requests to the fictional
 * records server over loopback, through web chat and the public API.
 */
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test, { after } from "node:test";
import { CLIENTS_DIR } from "../shared/installation-paths.js";
import { createRecordsServer, readRecordsFolder } from "../dev/records-server.js";
import { signBody } from "./outbound.js";

const SECRET = "brookfield-local-records-key-".padEnd(48, "x");
const records = createRecordsServer({
  secret: SECRET,
  files: readRecordsFolder(join(CLIENTS_DIR, "brookfield", "records")),
});
await new Promise<void>((resolve) => records.listen(0, "127.0.0.1", resolve));
const port = (records.address() as AddressInfo).port;
after(async () => {
  records.closeAllConnections();
  await new Promise((resolve) => records.close(resolve));
});

process.env.EUNOMIA_INSTALLATION = "brookfield";
process.env.BROOKFIELD_TOOLS_SIGNING_KEY = SECRET;
process.env.EUNOMIA_TOOLS_LOCAL_HOSTS = `records.brookfield.example=127.0.0.1:${port}`;
const { buildApp } = await import("../server.js");
const { withTempDir } = await import("../shared/test-temp-dir.js");
const { MemoryPlatformKeyStore, newPlatformKey } = await import("./keys.js");
const { MemoryPublicConversationStore } = await import("./conversations.js");
const { MemoryCustomerGrantStore } = await import("./customer-grants.js");

type App = ReturnType<typeof buildApp>;

async function withServer(run: (app: App, secret: string) => Promise<void>) {
  await withTempDir("eunomia-platform-records-", async (dir) => {
    const keys = new MemoryPlatformKeyStore();
    const { key, secret } = newPlatformKey({
      partnerId: "test-partner",
      name: "brookfield-web",
      scope: "runtime",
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
        customerGrants: new MemoryCustomerGrantStore({
          "test-partner": ["customer-001", "customer-002", "customer-003", "customer-004"],
        }),
      },
    });
    try {
      await run(app, secret);
    } finally {
      await app.close();
    }
  });
}

const chat = async (app: App, token: string, message: string) =>
  (
    await app.inject({
      method: "POST",
      url: "/v1/chat",
      headers: { authorization: `Bearer ${token}` },
      payload: { message },
    })
  ).json() as { intent: string; reply: string; toolCalled: string | null };

test("web chat: each resident gets their own balance from the council's system", async () => {
  await withServer(async (app) => {
    const alex = await chat(app, "demo-customer-001", "What's my council tax balance?");
    assert.equal(alex.intent, "record");
    assert.equal(alex.toolCalled, "getCouncilTaxBalance");
    assert.equal(
      alex.reply,
      "You have £842.50 left to pay on your council tax this year (band C). Your next instalment of £168.50 is due on 1 December 2026.",
    );
    const jamie = await chat(app, "demo-customer-002", "How much council tax do I owe?");
    assert.equal(
      jamie.reply,
      "You have £0.00 left to pay on your council tax this year (band B).",
      "no instalment part when there is none",
    );
  });
});

test("bin day: the council's system finds the resident's round; no address is sent", async () => {
  await withServer(async (app) => {
    const alex = await chat(app, "demo-customer-001", "Which day are my bins collected?");
    assert.equal(alex.intent, "record");
    assert.equal(alex.toolCalled, "getBinDay");
    assert.equal(
      alex.reply,
      "Your bins are collected every Tuesday. The next collection is recycling on 17 November 2026.",
    );
    const report = await chat(app, "demo-customer-001", "How do I report a missed bin collection?");
    assert.equal(report.intent, "faq", "a missed collection stays with the FAQ");
  });
});

test("an out-of-area resident still gets the out-of-area reply", async () => {
  await withServer(async (app) => {
    const sam = await chat(app, "demo-customer-004", "What's my council tax balance?");
    assert.equal(sam.intent, "out_of_scope");
  });
});

test("the public API: a platform's own conversation gets the same answer", async () => {
  await withServer(async (app, secret) => {
    const call = (url: string, payload: object) =>
      app.inject({
        method: "POST",
        url: `/public/v1${url}`,
        headers: { authorization: `Bearer ${secret}` },
        payload,
      });
    const started = await call("/conversations", {
      id: "c-rec",
      customer_id: "customer-003",
      channel: "web",
    });
    assert.equal(started.statusCode, 201, started.body);
    const message = await call("/conversations/c-rec/messages", {
      id: "m-1",
      body: "how much is left to pay on my council tax",
    });
    assert.equal(message.statusCode, 200, message.body);
    assert.equal(message.json().intent, "record");
    assert.match(message.json().body, /£613\.40 left to pay .*band A/);
  });
});

/** A raw request to the fictional records server, signed or not. */
const post = (body: string, signature?: string) =>
  fetch(`http://127.0.0.1:${port}/v1/council-tax/balance`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(signature ? { "eunomia-signature": signature } : {}),
    },
    body,
  });

test("the records server refuses an unsigned, stale or wrong-tool request and an unknown customer", async () => {
  const good = JSON.stringify({ tool: "getCouncilTaxBalance", customer_id: "customer-001" });
  assert.equal((await post(good, signBody(SECRET, good))).status, 200);
  assert.equal((await post(good)).status, 401);
  assert.equal((await post(good, signBody(SECRET, good, Date.now() - 600_000))).status, 401);
  assert.equal((await post(good, signBody("y".repeat(40), good))).status, 401);
  const wrongTool = JSON.stringify({ tool: "getBinDay", customer_id: "customer-001" });
  assert.equal((await post(wrongTool, signBody(SECRET, wrongTool))).status, 400);
  const nobody = JSON.stringify({ tool: "getCouncilTaxBalance", customer_id: "customer-999" });
  assert.equal((await post(nobody, signBody(SECRET, nobody))).status, 404);
});
