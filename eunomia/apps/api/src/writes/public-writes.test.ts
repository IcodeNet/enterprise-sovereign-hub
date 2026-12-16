/**
 * Giving notice through the public API (docs/public-api.md, Writes): the
 * platform's server sends its customer's message, shows the card the reply
 * carries in its own app, and relays the customer's press. The same write
 * service runs as for web chat, against the fictional savings platform on
 * loopback (test-savings-platform.ts).
 */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { withTempDir } from "../shared/test-temp-dir.js";
import { MemoryPublicConversationStore } from "../platform/conversations.js";
import { MemoryCustomerGrantStore } from "../platform/customer-grants.js";
import { MemoryPlatformKeyStore, newPlatformKey } from "../platform/keys.js";
import { AgentMessage, WriteView } from "../routes/public-api-schemas.js";
import { withHarness, type Harness } from "./test-savings-platform.js";
import { withoutTraceId } from "../platform/test-error-body.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";

const ALEX = "customer-001";
type Response = Awaited<ReturnType<Harness["app"]["inject"]>>;

async function withPublicApi(
  run: (api: {
    h: Harness;
    call: (method: "GET" | "POST", url: string, payload?: unknown) => Promise<Response>;
    ask: (message: string, customer?: string) => Promise<AgentReply>;
    keys: InstanceType<typeof MemoryPlatformKeyStore>;
  }) => Promise<void>,
  app: Record<string, unknown> = {},
) {
  const keys = new MemoryPlatformKeyStore();
  const { key, secret } = newPlatformKey({
    partnerId: "test-partner",
    name: "testsavings-app",
    scope: "runtime",
    now: new Date().toISOString(),
  });
  await keys.insert(key);
  await withHarness(
    async (h) => {
      const call = (method: "GET" | "POST", url: string, payload?: unknown) =>
        h.app.inject({
          method,
          url: `/public/v1${url}`,
          headers: { authorization: `Bearer ${secret}` },
          ...(payload === undefined ? {} : { payload: payload as object }),
        });
      let n = 0;
      const ask = async (message: string, customer = ALEX) => {
        n += 1;
        const conversation = `conv-${customer}`;
        await call("POST", "/conversations", {
          id: conversation,
          customer_id: customer,
          channel: "api",
        });
        const answered = await call("POST", `/conversations/${conversation}/messages`, {
          id: `m-${n}`,
          body: message,
        });
        assert.equal(answered.statusCode, 200, answered.body);
        return AgentMessage.parse(answered.json());
      };
      await run({ h, call, ask, keys });
    },
    {
      app: {
        publicApi: {
          keys,
          publicConversations: new MemoryPublicConversationStore(),
          customerGrants: new MemoryCustomerGrantStore({
            "test-partner": ["customer-001", "customer-006"],
          }),
        },
        ...app,
      },
    },
  );
}

type AgentReply = ReturnType<typeof AgentMessage.parse>;

test("a request to give notice returns the card for the platform's app; nothing is sent", async () => {
  await withPublicApi(async ({ h, ask }) => {
    const reply = await ask("Give notice on my notice account");
    assert.equal(reply.intent, "write");
    const card = reply.write_request!;
    assert.equal(card.title, "Give notice");
    assert.deepEqual(
      card.options.map((o) => [o.account_id, o.part]),
      [
        [
          "acc-2001",
          { min_minor_units: 100000, max_minor_units: 6400000, whole_minor_units: 6500000 },
        ],
      ],
    );
    assert.equal(card.warning, "Once notice is given, it can't be cancelled here.");
    assert.equal(h.sent.length, 0);
    const question = await ask("How much notice do I need to give?");
    assert.equal(question.write_request, undefined);
  });
});

test("the relayed press sends one request; relaying it again sends nothing more", async () => {
  await withPublicApi(async ({ h, call, ask }) => {
    const { write_request } = await ask("Give notice on my notice account");
    const id = write_request!.write_id;
    const press = { customer_id: ALEX, account_id: "acc-2001", amount_minor_units: 250000 };
    const both = await Promise.all([
      call("POST", `/writes/${id}/confirm`, press),
      call("POST", `/writes/${id}/confirm`, press),
    ]);
    assert.ok(both.every((r) => r.statusCode === 200));
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0]!.amount_minor_units, 250000);
    const again = WriteView.parse((await call("POST", `/writes/${id}/confirm`, press)).json());
    assert.equal(again.status, "done");
    assert.equal(again.amount_minor_units, 250000);
    assert.match(again.message ?? "", /to withdraw £2,500\.00/);
    assert.equal(again.can_confirm, false);
    assert.equal(h.sent.length, 1);
    const seen = await call("GET", `/writes/${id}?customer_id=${ALEX}`);
    assert.equal(WriteView.parse(seen.json()).status, "done");
  });
});

test("no answer from the platform is unconfirmed; confirming again sends the same key", async () => {
  await withPublicApi(async ({ h, call, ask }) => {
    const { write_request } = await ask("Give notice on my notice account");
    const id = write_request!.write_id;
    const press = { customer_id: ALEX, account_id: "acc-2001" };
    h.failNext("lost");
    const first = WriteView.parse((await call("POST", `/writes/${id}/confirm`, press)).json());
    assert.equal(first.status, "unconfirmed");
    assert.equal(first.can_confirm, true);
    const second = WriteView.parse((await call("POST", `/writes/${id}/confirm`, press)).json());
    assert.equal(second.status, "done");
    assert.equal(h.notice.given.size, 1);
    assert.deepEqual(
      h.sent.map((b) => b.idempotency_key),
      [id, id],
    );
  });
});

test("another customer, an account or amount not offered, and a bad id are refused in the public shape", async () => {
  await withPublicApi(async ({ h, call, ask }) => {
    const { write_request } = await ask("Give notice on my notice account");
    const id = write_request!.write_id;
    const confirm = (payload: unknown) => call("POST", `/writes/${id}/confirm`, payload);

    const other = await confirm({ customer_id: "customer-006", account_id: "acc-2001" });
    assert.equal(other.statusCode, 404);
    assert.equal(other.json().code, "not_found");
    const notOffered = await confirm({ customer_id: ALEX, account_id: "acc-1001" });
    assert.equal(notOffered.statusCode, 400);
    const tooMuch = await confirm({
      customer_id: ALEX,
      account_id: "acc-2001",
      amount_minor_units: 6450000,
    });
    assert.equal(tooMuch.statusCode, 400);
    assert.deepEqual(tooMuch.json().details.part, {
      min_minor_units: 100000,
      max_minor_units: 6400000,
    });
    for (const bad of [
      { account_id: "acc-2001" },
      { customer_id: ALEX, account_id: "acc-2001", amount_minor_units: 10.5 },
      { customer_id: ALEX, account_id: "acc-2001", extra: true },
    ]) {
      assert.equal((await confirm(bad)).statusCode, 400, JSON.stringify(bad));
    }
    assert.equal(
      (await call("POST", "/writes/not-a-uuid/confirm", { customer_id: ALEX, account_id: "x" }))
        .statusCode,
      400,
    );
    assert.equal((await call("GET", `/writes/${id}?customer_id=customer-006`)).statusCode, 404);
    assert.equal((await call("GET", `/writes/${id}`)).statusCode, 400);
    assert.equal(h.sent.length, 0);
  });
});

test("a press relayed without a platform key is refused", async () => {
  await withPublicApi(async ({ h, ask }) => {
    const { write_request } = await ask("Give notice on my notice account");
    for (const authorization of [undefined, "Bearer demo-customer-001"]) {
      const response = await h.app.inject({
        method: "POST",
        url: `/public/v1/writes/${write_request!.write_id}/confirm`,
        ...(authorization ? { headers: { authorization } } : {}),
        payload: { customer_id: ALEX, account_id: "acc-2001" },
      });
      assert.equal(response.statusCode, 401);
    }
    assert.equal(h.sent.length, 0);
  });
});

test("maintenance pauses a relayed press, in the public shape, and nothing is sent", async () => {
  await withTempDir("eunomia-public-writes-", async (dir) => {
    const maintenanceFile = join(dir, "maintenance.json");
    await withPublicApi(
      async ({ h, call, ask }) => {
        const { write_request } = await ask("Give notice on my notice account");
        await writeFile(
          maintenanceFile,
          JSON.stringify({ until: new Date(Date.now() + 60_000).toISOString() }),
        );
        const paused = await call("POST", `/writes/${write_request!.write_id}/confirm`, {
          customer_id: ALEX,
          account_id: "acc-2001",
        });
        assert.equal(paused.statusCode, 503);
        assert.deepEqual(Object.keys(paused.json()).sort(), ["code", "details", "message"]);
        assert.equal(h.sent.length, 0);
      },
      { maintenanceFile },
    );
  });
});

test("another partner's key, not allowed this customer, cannot see or confirm the write (issue #49)", async () => {
  await withPublicApi(async ({ h, call, ask, keys }) => {
    const { write_request } = await ask("Give notice on my notice account");
    const id = write_request!.write_id;
    const other = newPlatformKey({
      partnerId: "other-partner",
      name: "other-app",
      scope: "runtime",
      now: new Date().toISOString(),
    });
    await keys.insert(other.key);
    const asOther = (method: "GET" | "POST", url: string, payload?: object) =>
      h.app.inject({
        method,
        url: `/public/v1${url}`,
        headers: { authorization: `Bearer ${other.secret}` },
        ...(payload ? { payload } : {}),
      });
    const press = { customer_id: ALEX, account_id: "acc-2001" };
    const seen = await asOther("GET", `/writes/${id}?customer_id=${ALEX}`);
    const pressed = await asOther("POST", `/writes/${id}/confirm`, press);
    const missing = await call(
      "GET",
      `/writes/00000000-0000-4000-8000-000000000000?customer_id=${ALEX}`,
    );
    for (const response of [seen, pressed]) {
      assert.equal(response.statusCode, 404, response.body);
      assert.deepEqual(
        withoutTraceId(response),
        withoutTraceId(missing),
        "the same as a write that does not exist",
      );
    }
    assert.equal(h.sent.length, 0, "nothing was sent");
    // The partner that is allowed this customer still can.
    assert.equal((await call("POST", `/writes/${id}/confirm`, press)).statusCode, 200);
    assert.equal(h.sent.length, 1);
  });
});
