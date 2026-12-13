/**
 * E08 (issue #29): tenant isolation in the two places that keep customers
 * apart in their own code, which tenant-isolation.test.ts does not reach.
 * Tenant isolation means one customer (a "tenant") can neither see nor act on
 * another customer's records or activity.
 *
 * 1. The realtime event stream (GET /v1/realtime/stream). This is a live feed
 *    (Server-Sent Events: the server keeps one HTTP connection open and keeps
 *    writing to it). Events are routed by customer id. Customer 001 and 002 each
 *    open the stream, 001 sends a chat message, then 002 does too. 001's stream
 *    must carry 001's events (so the check is not vacuous), and neither stream
 *    may carry an event, or a trace id, belonging to the other customer.
 * 2. The partner API (/public/v1). A partner system names the customer with
 *    `customer_id`, and the routes check ownership themselves. Writes are
 *    covered in writes/public-writes.test.ts. Here: a conversation id already in
 *    use by one customer cannot be taken over by naming another. On an
 *    existing conversation's message or assignee route, a body naming another
 *    customer is refused. A partner chat turn's trace is readable only by its
 *    own customer, and its events reach only that customer's stream.
 *
 * Everything runs offline (the rule-based classifier, a fictional savings
 * platform on loopback): no paid model is called.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { MemoryPlatformKeyStore, newPlatformKey } from "../platform/keys.js";
import { MemoryPublicConversationStore } from "../platform/conversations.js";
import { MemoryCustomerGrantStore } from "../platform/customer-grants.js";
import type { RealtimeEvent } from "../realtime/event-bus.js";
import { withHarness, type Harness } from "../writes/test-savings-platform.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule"; // offline rules, no paid model

/** Sign-in tokens of two different customers (auth/demo-tokens.ts) and the ids they sign in as. */
const TOKEN_001 = "demo-customer-001";
const TOKEN_002 = "demo-customer-002";
const ID_001 = "customer-001";
const ID_002 = "customer-002";
/** The longest any wait may take, so a broken stream fails the test instead of hanging it. */
const WAIT_MS = 5000;

type Response = Awaited<ReturnType<Harness["app"]["inject"]>>;

/** A stream held open over a real local connection; every event it receives is kept in `events`. */
interface OpenStream {
  events: RealtimeEvent[];
  /** Resolves once an event matching `match` has arrived; fails after WAIT_MS. */
  waitFor(match: (event: RealtimeEvent) => boolean, what: string): Promise<void>;
}

/** Opens the stream as `token`, runs `run`, and always closes the connection afterwards. */
async function withStream(
  h: Harness,
  token: string,
  run: (stream: OpenStream) => Promise<void>,
): Promise<void> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), WAIT_MS * 4); // last-resort cut-off
  try {
    if (h.app.server.address() === null) await h.app.listen({ port: 0, host: "127.0.0.1" });
    const address = h.app.server.address();
    assert.ok(address !== null && typeof address === "object", "the test server has no port");
    const response = await fetch(`http://127.0.0.1:${address.port}/v1/realtime/stream`, {
      headers: { authorization: `Bearer ${token}` },
      signal: stop.signal,
    });
    assert.equal(response.status, 200);
    const events: RealtimeEvent[] = [];
    const listeners = new Set<() => void>();
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          pending += decoder.decode(value, { stream: true });
          // Each event ends with a blank line; its payload is the "data:" line.
          const parts = pending.split("\n\n");
          pending = parts.pop() ?? "";
          for (const part of parts) {
            const data = part.split("\n").find((line) => line.startsWith("data: "));
            if (data) events.push(JSON.parse(data.slice("data: ".length)) as RealtimeEvent);
          }
          for (const wake of listeners) wake();
        }
      } catch {
        // The connection was closed on purpose (see `finally` below).
      }
    })();
    const waitFor = (match: (event: RealtimeEvent) => boolean, what: string) =>
      new Promise<void>((resolve, reject) => {
        const check = () => {
          if (!events.some(match)) return;
          clearTimeout(giveUp);
          listeners.delete(check);
          resolve();
        };
        const giveUp = setTimeout(() => {
          listeners.delete(check);
          reject(new Error(`timed out waiting for ${what}; got ${JSON.stringify(events)}`));
        }, WAIT_MS);
        listeners.add(check);
        check();
      });
    await run({ events, waitFor });
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}

const chatAs = (h: Harness, token: string, message: string) =>
  h.app.inject({
    method: "POST",
    url: "/v1/chat",
    headers: { authorization: `Bearer ${token}` },
    payload: { message },
  });

test("the realtime stream carries a customer's own events and never another customer's", async () => {
  await withHarness(async (h) => {
    await withStream(h, TOKEN_001, async (stream001) => {
      await withStream(h, TOKEN_002, async (stream002) => {
        await stream001.waitFor((e) => e.type === "connected", "001 connected");
        await stream002.waitFor((e) => e.type === "connected", "002 connected");

        // 001 sends a chat message; it emits events, and 001's stream must show them.
        const first = await chatAs(h, TOKEN_001, "show my balance");
        assert.equal(first.statusCode, 200, first.body);
        const trace001 = (first.json() as { traceId: string }).traceId;
        await stream001.waitFor(
          (e) => e.type === "turn_received" && e.traceId === trace001,
          "001's own turn on 001's stream",
        );

        // Then 002 does the same. Events are sent the moment they happen, so by the time
        // 002's own event has arrived, anything 001's turn leaked would already be here.
        const second = await chatAs(h, TOKEN_002, "show my balance");
        assert.equal(second.statusCode, 200, second.body);
        const trace002 = (second.json() as { traceId: string }).traceId;
        await stream002.waitFor(
          (e) => e.type === "turn_received" && e.traceId === trace002,
          "002's own turn on 002's stream",
        );

        // And 001 once more: 001's stream receives events in order, so once this
        // turn has arrived, anything 002's turn leaked to 001 would be here too.
        const third = await chatAs(h, TOKEN_001, "show my balance");
        assert.equal(third.statusCode, 200, third.body);
        const trace001Again = (third.json() as { traceId: string }).traceId;
        await stream001.waitFor(
          (e) => e.type === "turn_received" && e.traceId === trace001Again,
          "001's second turn on 001's stream",
        );

        assert.ok(stream002.events.length > 1, "002 saw only its own events, not nothing at all");
        for (const e of stream002.events) {
          assert.equal(e.customerId, ID_002, `002's stream carried ${JSON.stringify(e)}`);
          assert.notEqual(e.traceId, trace001, "002's stream carried 001's trace id");
        }
        for (const e of stream001.events) {
          assert.equal(e.customerId, ID_001, `001's stream carried ${JSON.stringify(e)}`);
          assert.notEqual(e.traceId, trace002, "001's stream carried 002's trace id");
        }
      });
    });
  });
});

/** Runs `run` against the server with the public API switched on, and a platform key (a secret the business gave the partner system). */
async function withPartner(
  run: (api: {
    h: Harness;
    call: (method: "GET" | "POST" | "PUT", url: string, payload?: unknown) => Promise<Response>;
  }) => Promise<void>,
): Promise<void> {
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
      const call = (method: "GET" | "POST" | "PUT", url: string, payload?: unknown) =>
        h.app.inject({
          method,
          url: `/public/v1${url}`,
          headers: { authorization: `Bearer ${secret}` },
          ...(payload === undefined ? {} : { payload: payload as object }),
        });
      await run({ h, call });
    },
    {
      app: {
        publicApi: {
          keys,
          publicConversations: new MemoryPublicConversationStore(),
          customerGrants: new MemoryCustomerGrantStore({
            "test-partner": ["customer-001", "customer-002"],
          }),
        },
      },
    },
  );
}

test("a partner conversation belongs to its customer: another customer cannot take it over, use it or read its trace", async () => {
  await withPartner(async ({ h, call }) => {
    const mine = { id: "conv-001", customer_id: ID_001, channel: "api" };
    assert.equal((await call("POST", "/conversations", mine)).statusCode, 201);

    // Naming 002 for the same conversation id is refused ("already exists"), and says nothing
    // about whose conversation it is.
    const takeover = await call("POST", "/conversations", { ...mine, customer_id: ID_002 });
    assert.equal(takeover.statusCode, 409, takeover.body);
    assert.ok(!takeover.body.includes(ID_001), "the refusal named the other customer");
    const stillMine = (await call("GET", "/conversations/conv-001")).json() as {
      customer_id: string;
    };
    assert.equal(stillMine.customer_id, ID_001, "the failed takeover changed the owner");

    // A customer_id is not accepted on the routes that act on an existing conversation (the
    // conversation already knows its customer), so a message or assignment cannot
    // be redirected to another customer; the body is refused as invalid and nothing changes.
    for (const [method, url, payload] of [
      ["POST", "/conversations/conv-001/messages", { id: "m-x", body: "hi", customer_id: ID_002 }],
      ["PUT", "/conversations/conv-001/assignee", { assignee_type: "person", customer_id: ID_002 }],
    ] as const) {
      const refused = await call(method, url, payload);
      assert.equal(refused.statusCode, 400, `${method} ${url}: ${refused.body}`);
    }
    assert.equal(
      ((await call("GET", "/conversations/conv-001")).json() as { status: string }).status,
      "open",
      "a refused request still changed the conversation",
    );

    // 001's partner chat turn makes a trace and events for 001 only.
    const answered = await call("POST", "/conversations/conv-001/messages", {
      id: "m-1",
      body: "show my balance",
    });
    assert.equal(answered.statusCode, 200, answered.body);
    const { trace_id: traceId } = answered.json() as { trace_id: string };
    assert.ok(traceId, "the partner reply carries a trace id");

    const asCustomer = (token: string) =>
      h.app.inject({
        method: "GET",
        url: `/v1/traces/${traceId}`,
        headers: { authorization: `Bearer ${token}` },
      });
    assert.equal((await asCustomer(TOKEN_001)).statusCode, 200, "001 can read their own trace");
    assert.equal((await asCustomer(TOKEN_002)).statusCode, 404, "002 must not see 001's trace");
  });
});

test("a partner chat turn for one customer sends events to that customer's stream only", async () => {
  await withPartner(async ({ h, call }) => {
    await withStream(h, TOKEN_001, async (stream001) => {
      await withStream(h, TOKEN_002, async (stream002) => {
        await stream001.waitFor((e) => e.type === "connected", "001 connected");
        await stream002.waitFor((e) => e.type === "connected", "002 connected");
        const c1 = { id: "c-1", customer_id: ID_001, channel: "api" };
        assert.equal((await call("POST", "/conversations", c1)).statusCode, 201);
        const answered = await call("POST", "/conversations/c-1/messages", {
          id: "m-1",
          body: "show my balance",
        });
        assert.equal(answered.statusCode, 200, answered.body);
        const { trace_id: traceId } = answered.json() as { trace_id: string };
        await stream001.waitFor((e) => e.traceId === traceId, "the partner turn on 001's stream");

        // 002 then acts for itself; once that shows, a leak of 001's turn would have shown too.
        const c2 = { id: "c-2", customer_id: ID_002, channel: "api" };
        assert.equal((await call("POST", "/conversations", c2)).statusCode, 201);
        const m2 = { id: "m-2", body: "show my balance" };
        assert.equal((await call("POST", "/conversations/c-2/messages", m2)).statusCode, 200);
        await stream002.waitFor((e) => e.type === "turn_received", "002's own partner turn");
        for (const e of stream002.events) {
          assert.equal(e.customerId, ID_002, `002's stream carried ${JSON.stringify(e)}`);
          assert.notEqual(e.traceId, traceId, "002's stream carried 001's partner trace id");
        }
      });
    });
  });
});
