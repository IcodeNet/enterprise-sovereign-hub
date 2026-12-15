/**
 * E11, doc 19 section 4, item 8, rework: where in the request a full
 * process refuses a turn. A profile of the load script at 200 connections
 * showed each refusal still paying for the maintenance switch file read
 * (about 15% of the thread), two request log lines with redaction (about
 * 12%) and the catalogue's wording lookup, so refusals crowded out the
 * turns already accepted. Here: the refusal comes before the maintenance
 * read, the body parse and sign-in, on every door, and writes no request
 * log line of its own, only a short summary at most once a second.
 */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import { MemoryPublicConversationStore } from "./platform/conversations.js";
import { MemoryCustomerGrantStore } from "./platform/customer-grants.js";
import { MemoryPlatformKeyStore } from "./platform/keys.js";
import { buildApp } from "./server.js";
import { withTempDir } from "./shared/test-temp-dir.js";
import { OVERLOADED_RETRY_AFTER_SECONDS } from "./shared/turn-slots.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";

interface LogLine {
  msg?: string;
  reqId?: string;
  level?: number;
  refused?: number;
}

/** A full process (limit 1, one chat turn held), with its log lines kept. */
async function withFullServer(
  run: (input: {
    app: ReturnType<typeof buildApp>;
    lines: LogLine[];
    maintenanceFile: string;
  }) => Promise<void>,
) {
  await withTempDir("eunomia-overload-", async (dir) => {
    const lines: LogLine[] = [];
    const stream = new Writable({
      write(chunk, _encoding, done) {
        for (const text of String(chunk).split("\n")) {
          if (text.trim() !== "") lines.push(JSON.parse(text) as LogLine);
        }
        done();
      },
    });
    let releaseHeld!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseHeld = resolve;
    });
    const maintenanceFile = join(dir, "maintenance.json");
    const app = buildApp({
      logger: { level: "info", stream },
      maxTurnsInFlight: 1,
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      conversationStorePath: join(dir, "conversations.json"),
      maintenanceFile,
      inboundRouteConfig: {
        channelSecret: "overload-secret",
        channelCustomersJson: '{"telegram-bot-1":["customer-001"]}',
      },
      publicApi: {
        keys: new MemoryPlatformKeyStore(),
        publicConversations: new MemoryPublicConversationStore(),
        customerGrants: new MemoryCustomerGrantStore({}),
      },
      chatTurnDeps: {
        classifyIntent: async () => {
          await held;
          throw new Error("held turn released");
        },
      },
    });
    try {
      const holding = app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: "Bearer demo-customer-001" },
        payload: { message: "what is my balance?" },
      });
      // The held turn has its slot once the classifier is waiting.
      const deadline = Date.now() + 5_000;
      for (;;) {
        const probe = await app.inject({ method: "POST", url: "/v1/chat", payload: "{" });
        if (probe.statusCode === 503) break;
        if (Date.now() > deadline) assert.fail("the held turn never filled the process");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      lines.length = 0;
      await run({ app, lines, maintenanceFile });
      releaseHeld();
      await holding;
    } finally {
      releaseHeld();
      await app.close();
    }
  });
}

/** Malformed JSON with no sign-in: answered 503, not 400 or 401, only if nothing was parsed or checked. */
const DOORS = [
  { name: "web chat", url: "/v1/chat", code: (body: Record<string, unknown>) => body.errorClass },
  {
    name: "inbound",
    url: "/v1/inbound/telegram",
    code: (body: Record<string, unknown>) => body.errorClass,
  },
  {
    name: "public API",
    url: "/public/v1/conversations/c-1/messages",
    code: (body: Record<string, unknown>) => body.code,
  },
] as const;

test("a full process refuses on every door before the body is read or the caller signed in", async () => {
  await withFullServer(async ({ app }) => {
    for (const door of DOORS) {
      const response = await app.inject({
        method: "POST",
        url: door.url,
        headers: { "content-type": "application/json" },
        payload: "{not json",
      });
      assert.equal(response.statusCode, 503, `${door.name}: ${response.body}`);
      assert.equal(response.headers["retry-after"], String(OVERLOADED_RETRY_AFTER_SECONDS));
      assert.match(String(door.code(response.json())), /^(overloaded|unavailable)$/, door.name);
    }
  });
});

test("the refusal comes before the maintenance switch is read", async () => {
  await withFullServer(async ({ app, maintenanceFile }) => {
    // A switch file that cannot be read fails closed as maintenance, so a read would show.
    await writeFile(maintenanceFile, "not json");
    const response = await app.inject({ method: "POST", url: "/v1/chat", payload: "{" });
    assert.equal(response.statusCode, 503);
    assert.equal(response.json().errorClass, "overloaded");
  });
});

test("routes that are not turns are not refused", async () => {
  await withFullServer(async ({ app }) => {
    assert.equal((await app.inject({ method: "GET", url: "/health" })).statusCode, 200);
  });
});

test("a refusal writes no request log line; a summary at most once a second says how many", async () => {
  await withFullServer(async ({ app, lines }) => {
    for (let index = 0; index < 20; index += 1) {
      await app.inject({ method: "POST", url: "/v1/chat", payload: "{" });
    }
    const requestLines = lines.filter(
      (line) => line.msg === "incoming request" || line.msg === "request completed",
    );
    assert.deepEqual(requestLines, [], "no per-refusal request log lines");
    const summaries = lines.filter((line) => line.msg === "turns refused: process full");
    assert.ok(summaries.length <= 1, `${summaries.length} summary lines`);
    // A later refusal, after the second has passed, reports the count it holds.
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    await app.inject({ method: "POST", url: "/v1/chat", payload: "{" });
    const all = lines.filter((line) => line.msg === "turns refused: process full");
    const counted = all.reduce((sum, line) => sum + (line.refused ?? 0), 0);
    // At least these 21: a refusal made while waiting for the process to fill may be counted too.
    assert.ok(counted >= 21, `${counted} refusals counted`);
  });
});
