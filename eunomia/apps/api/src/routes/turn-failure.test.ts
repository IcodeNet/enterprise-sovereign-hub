/**
 * Design review section 2: a step that throws ends the turn closed. The
 * customer gets the catalogue's wording for `internal` (never the internal
 * message), the audit log gets a turn_failed row, and the live feed gets a
 * turn_failed event. Before, the error escaped as a bare 500 with no audit
 * row, no event and no wording.
 */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { TOOL_TIME_LIMIT_MS, ToolTimeoutError } from "@eunomia/tools/kit";
import { OutboundError } from "../platform/outbound.js";
import { realtimeEventBus, type RealtimeEvent } from "../realtime/event-bus.js";
import { buildApp } from "../server.js";
import { withTempDir } from "../shared/test-temp-dir.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";
const SECRET = "turn-failure-secret";

const brokenClassifier = async () => {
  throw new Error("classifier db password rejected at /srv/secret.ts:42");
};

async function withBrokenApp(
  run: (app: ReturnType<typeof buildApp>, dir: string, events: RealtimeEvent[]) => Promise<void>,
) {
  await withTempDir("eunomia-turn-failure-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      inboundRouteConfig: {
        channelSecret: SECRET,
        channelCustomersJson: '{"telegram-bot-1":["customer-001"]}',
        maxSignatureAgeSeconds: 300,
      },
      chatTurnDeps: { classifyIntent: brokenClassifier },
    });
    const events: RealtimeEvent[] = [];
    const unsubscribe = realtimeEventBus.subscribe("customer-001", (event) => events.push(event));
    try {
      await run(app, dir, events);
    } finally {
      unsubscribe();
      await app.close();
    }
  });
}

async function auditRows(dir: string) {
  const text = await readFile(join(dir, "policy-audit.jsonl"), "utf8").catch(() => "");
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as { outcome: string });
}

function assertFailedClosed(body: Record<string, unknown>) {
  assert.equal(body.errorClass, "internal");
  assert.equal(body.reply, "Something went wrong on our side. Nothing has changed.");
  assert.equal(body.retryable, true);
  assert.ok(typeof body.traceId === "string");
  // Only the leaked text itself: a random trace id can contain "42".
  assert.doesNotMatch(JSON.stringify(body), /password|secret\.ts:42/);
}

test("web chat: a step that throws fails closed with wording, an audit row and a live event", async () => {
  await withBrokenApp(async (app, dir, events) => {
    const response = await app.inject({
      method: "POST",
      url: "/v1/chat",
      headers: { authorization: "Bearer demo-customer-001" },
      payload: { message: "what is my balance?" },
    });
    assert.equal(response.statusCode, 500);
    assertFailedClosed(response.json() as Record<string, unknown>);
    // The tamper-evident audit row records the outcome; the trace records the error class.
    const rows = await auditRows(dir);
    assert.equal(rows.at(-1)?.outcome, "turn_failed");
    const traces = JSON.parse(await readFile(join(dir, "traces.json"), "utf8")) as {
      records: Array<{ outcome: string; errorClass: string | null }>;
    };
    assert.equal(traces.records.at(-1)?.outcome, "turn_failed");
    assert.equal(traces.records.at(-1)?.errorClass, "internal");
    assert.ok(events.some((event) => event.type === "turn_failed"));
  });
});

test("inbound: a step that throws fails closed the same way", async () => {
  await withBrokenApp(async (app, dir) => {
    const message = "what is my balance?";
    // A fresh id each run: the database replay check keeps ids for 5 minutes (issue #140).
    const externalMessageId = `turn-failure-${randomUUID()}`;
    const timestamp = Math.floor(Date.now() / 1000);
    const signed = [
      ["channel", "telegram"],
      ["channelId", "telegram-bot-1"],
      ["customerId", "customer-001"],
      ["message", message],
      ["externalMessageId", externalMessageId],
      ["timestamp", String(timestamp)],
    ]
      .map(([name, value]) => `${name}:${Buffer.byteLength(value, "utf8")}:${value}`)
      .join("|");
    const response = await app.inject({
      method: "POST",
      url: "/v1/inbound/telegram",
      headers: {
        "channel-id": "telegram-bot-1",
        "channel-signature": createHmac("sha256", SECRET).update(signed).digest("hex"),
        "channel-timestamp": String(timestamp),
        "content-type": "application/json",
      },
      payload: { customerId: "customer-001", message, externalMessageId },
    });
    assert.equal(response.statusCode, 500);
    assertFailedClosed(response.json() as Record<string, unknown>);
    assert.equal((await auditRows(dir)).at(-1)?.outcome, "turn_failed");
  });
});

/**
 * Design review section 3: one turn deadline, passed to the ports as an
 * AbortSignal, so a hung dependency (or retries adding up) cannot hold a
 * customer past it. The turn then fails as turn_deadline.
 */
test("a turn past its deadline fails as turn_deadline, and the ports were given the signal", async () => {
  await withTempDir("eunomia-turn-deadline-", async (dir) => {
    let sawSignal: AbortSignal | undefined;
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      turnDeadlineMs: 50,
      chatTurnDeps: {
        classifyIntent: (_message, _ctx, options) => {
          sawSignal = options.signal;
          return new Promise(() => {});
        },
      },
    });
    try {
      const startedAt = Date.now();
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001" },
        payload: { message: "what is my balance?" },
      });
      assert.ok(Date.now() - startedAt < 2_000, "answered soon after the deadline");
      assert.equal(response.statusCode, 503);
      const body = response.json() as { errorClass: string; reply: string; retryable: boolean };
      assert.equal(body.errorClass, "turn_deadline");
      assert.equal(body.reply, "That took too long. Please try again.");
      assert.equal(sawSignal?.aborted, true);
    } finally {
      await app.close();
    }
  });
});

test("an account service that stays down: 200 with plain wording, retryable, and a turn_failed audit row", async () => {
  await withTempDir("eunomia-tool-down-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      chatTurnDeps: {
        sleep: async () => {},
        runAgent: async () => {
          throw new Error("account service ECONNREFUSED 10.1.2.3");
        },
      },
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001" },
        payload: { message: "what is my balance?" },
      });
      assert.equal(response.statusCode, 200);
      const body = response.json() as { errorClass: string; reply: string; retryable: boolean };
      assert.equal(body.errorClass, "tool_unavailable");
      assert.match(
        body.reply,
        /^I can't reach your account details right now\. Nothing has changed\./,
      );
      assert.equal(body.retryable, true);
      assert.doesNotMatch(response.body, /ECONNREFUSED|10\.1\.2\.3/);
      assert.equal((await auditRows(dir)).at(-1)?.outcome, "turn_failed");
    } finally {
      await app.close();
    }
  });
});

/**
 * E06 PR 3: a tool past its own time limit (ToolTimeoutError) fails the turn
 * exactly as a platform that does not answer does: retried once, then
 * tool_unavailable with the same fixed reply. And the run-tool step hands the
 * turn's deadline signal to the agent, so the savings data reads get it.
 */
test("a tool past its time limit ends the turn like a platform timeout: same class, same reply, and the agent got the turn's signal", async () => {
  const outcomes: Array<{ errorClass: string; reply: string; retryable: boolean; status: number }> =
    [];
  const signals: Array<AbortSignal | undefined> = [];
  for (const failure of [
    () => new ToolTimeoutError("getAccountDetails", TOOL_TIME_LIMIT_MS),
    () => new OutboundError("no answer within 5000 ms", "timeout"),
  ]) {
    await withTempDir("eunomia-tool-timeout-", async (dir) => {
      let calls = 0;
      const app = buildApp({
        approvalStorePath: join(dir, "approvals.json"),
        challengeStorePath: join(dir, "challenges.json"),
        traceStorePath: join(dir, "traces.json"),
        policyAuditPath: join(dir, "policy-audit.jsonl"),
        chatTurnDeps: {
          sleep: async () => {},
          runAgent: async (_message, ctx) => {
            calls += 1;
            signals.push(ctx.signal);
            throw failure();
          },
        },
      });
      try {
        const response = await app.inject({
          method: "POST",
          url: "/v1/chat",
          headers: { authorization: "Bearer demo-customer-001" },
          payload: { message: "what is my balance?" },
        });
        const body = response.json() as { errorClass: string; reply: string; retryable: boolean };
        outcomes.push({
          errorClass: body.errorClass,
          reply: body.reply,
          retryable: body.retryable,
          status: response.statusCode,
        });
        assert.equal(calls, 2, "retried once, like any outage");
        assert.doesNotMatch(response.body, /8000 ms|5000 ms/);
      } finally {
        await app.close();
      }
    });
  }
  assert.equal(outcomes[0]?.errorClass, "tool_unavailable");
  assert.deepEqual(outcomes[0], outcomes[1]);
  assert.equal(signals.length, 4);
  assert.ok(signals.every((signal) => signal instanceof AbortSignal));
});
