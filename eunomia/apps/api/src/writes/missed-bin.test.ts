/**
 * Reporting a missed bin end to end (docs/platform-tools.md, Writes): the
 * real server, Brookfield's own tools.json, the fictional council's system
 * (dev/council-platform.ts) on loopback. The card offers only the
 * collections the council says may still be reported; the resident's press
 * sends one signed report, and they are told the council's answer.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test, { after } from "node:test";
import { councilHandlers, nextWorkingDay, roundsFrom } from "../dev/council-platform.js";
import { CLIENTS_DIR } from "../shared/installation-paths.js";
import { createRecordsServer, readRecordsFolder } from "../dev/records-server.js";

const TODAY = new Date().toISOString().slice(0, 10);
const daysFrom = (days: number) => {
  const date = new Date(`${TODAY}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const longDate = (isoDate: string) =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${isoDate}T00:00:00Z`));

/** Alex's collections as the council sends them: two still reportable, one past its day, one to come. */
const ALEX_COLLECTIONS = [
  {
    collectionId: "col-recycling-1",
    bins: "recycling",
    collectionDate: daysFrom(-1),
    reportableUntil: TODAY,
  },
  {
    collectionId: "col-food-1",
    bins: "food waste",
    collectionDate: daysFrom(-1),
    reportableUntil: daysFrom(1),
  },
  {
    collectionId: "col-general-0",
    bins: "general waste",
    collectionDate: daysFrom(-8),
    reportableUntil: daysFrom(-7),
  },
  {
    collectionId: "col-general-2",
    bins: "general waste",
    collectionDate: daysFrom(6),
    reportableUntil: daysFrom(7),
  },
];

const SECRET = "brookfield-local-records-key-".padEnd(48, "x");
const files = readRecordsFolder(join(CLIENTS_DIR, "brookfield", "records"));
const tools = JSON.parse(readFileSync(join(CLIENTS_DIR, "brookfield", "tools.json"), "utf8")) as {
  tools: Record<string, { url: string }>;
};
const pathOf = (tool: string) => new URL(tools.tools[tool]!.url).pathname;
let collections: Record<string, typeof ALEX_COLLECTIONS> = { "customer-001": ALEX_COLLECTIONS };
const council = councilHandlers(
  { collections: pathOf("listRecentCollections"), report: pathOf("reportMissedBin") },
  { today: () => TODAY, collections: () => collections },
);
const sent: Array<Record<string, unknown>> = [];
let answerOverride: unknown = null;
const report = {
  ...council.report,
  answer(customerId: string, body: Record<string, unknown>) {
    sent.push(body);
    if (answerOverride !== null) {
      const override = answerOverride;
      answerOverride = null;
      return override;
    }
    return council.report.answer(customerId, body);
  },
};
const server = createRecordsServer({
  secret: SECRET,
  files,
  writes: [council.collections, report],
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as AddressInfo).port;
after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";
process.env.EUNOMIA_INSTALLATION = "brookfield";
process.env.BROOKFIELD_TOOLS_SIGNING_KEY = SECRET;
process.env.EUNOMIA_TOOLS_LOCAL_HOSTS = `records.brookfield.example=127.0.0.1:${port}`;
const { buildApp } = await import("../server.js");
const { withTempDir } = await import("../shared/test-temp-dir.js");

type App = ReturnType<typeof buildApp>;
interface ChatBody {
  intent: string;
  reply: string;
  writeRequest?: {
    writeId: string;
    title: string;
    legend: string;
    options: Array<{ accountId: string; account: string; line: string; part: unknown }>;
    confirmLabel: string;
    warning: string | null;
  };
}

async function withServer(run: (app: App) => Promise<void>) {
  sent.length = 0;
  council.report.reported.clear();
  collections = { "customer-001": ALEX_COLLECTIONS };
  await withTempDir("eunomia-missed-bin-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      conversationStorePath: join(dir, "conversations.json"),
      writeStorePath: join(dir, "writes.json"),
      logger: false,
    });
    try {
      await run(app);
    } finally {
      await app.close();
    }
  });
}

const chat = async (app: App, message: string, token = "demo-customer-001") =>
  (
    await app.inject({
      method: "POST",
      url: "/v1/chat",
      headers: { authorization: `Bearer ${token}` },
      payload: { message },
    })
  ).json() as ChatBody;
const confirm = (app: App, writeId: string, accountId: string, token = "demo-customer-001") =>
  app.inject({
    method: "POST",
    url: `/v1/writes/${writeId}/confirm`,
    headers: { authorization: `Bearer ${token}` },
    payload: { accountId },
  });

test("a missed bin: the card offers only the collections the council still takes a report of; nothing is sent", async () => {
  await withServer(async (app) => {
    const body = await chat(app, "My recycling wasn't collected");
    assert.equal(body.intent, "write");
    const card = body.writeRequest!;
    assert.equal(card.title, "Report a missed bin");
    assert.equal(card.legend, "Collection");
    assert.deepEqual(
      card.options.map((o) => [o.accountId, o.account, o.line, o.part]),
      [
        [
          "col-recycling-1",
          "Recycling",
          `Due on ${longDate(daysFrom(-1))}. You can report it until ${longDate(TODAY)}.`,
          null,
        ],
        [
          "col-food-1",
          "Food waste",
          `Due on ${longDate(daysFrom(-1))}. You can report it until ${longDate(daysFrom(1))}.`,
          null,
        ],
      ],
    );
    assert.equal(card.confirmLabel, "Report missed bin");
    assert.equal(
      card.warning,
      "Once a missed bin is reported, the report can't be withdrawn here.",
    );
    assert.equal(sent.length, 0);
  });
});

test("the press sends one signed report naming the collection; the resident is told the council's answer", async () => {
  await withServer(async (app) => {
    const { writeRequest } = await chat(app, "Please report a missed bin");
    const id = writeRequest!.writeId;
    const both = await Promise.all([
      confirm(app, id, "col-food-1"),
      confirm(app, id, "col-food-1"),
    ]);
    assert.ok(both.every((r) => r.statusCode === 200));
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.collection_id, "col-food-1");
    assert.equal(sent[0]!.account_id, undefined);
    assert.equal(sent[0]!.customer_id, "customer-001");
    assert.equal(sent[0]!.idempotency_key, id);
    const view = (await confirm(app, id, "col-food-1")).json() as {
      status: string;
      message: string;
      canConfirm: boolean;
    };
    assert.equal(view.status, "done");
    assert.match(
      view.message,
      new RegExp(
        `^Your missed food waste collection from ${longDate(daysFrom(-1))} has been reported\\. Reference MB-[0-9A-F]{8}\\.$`,
      ),
    );
    assert.equal(view.canConfirm, false);
    assert.equal(sent.length, 1);
  });
});

test("the council's refusal is shown as it was sent; no answer is unconfirmed, never done", async () => {
  await withServer(async (app) => {
    const first = (await chat(app, "They missed my bin")).writeRequest!;
    council.report.reported.set("customer-001:col-recycling-1", {});
    const refused = (await confirm(app, first.writeId, "col-recycling-1")).json() as {
      status: string;
      message: string;
    };
    assert.equal(refused.status, "refused");
    assert.equal(
      refused.message,
      `The missed recycling collection from ${longDate(daysFrom(-1))} was not reported. The reason given: This missed collection has already been reported.`,
    );

    const second = (await chat(app, "My bins were not emptied")).writeRequest!;
    answerOverride = { status: "maybe" };
    const lost = (await confirm(app, second.writeId, "col-food-1")).json() as {
      status: string;
      message: string;
      canConfirm: boolean;
    };
    assert.equal(lost.status, "unconfirmed");
    assert.equal(
      lost.message,
      `We could not confirm that the missed food waste collection from ${longDate(daysFrom(-1))} was reported. Please check with the council before trying again.`,
    );
    assert.equal(lost.canConfirm, true);
    const retried = (await confirm(app, second.writeId, "col-food-1")).json() as { status: string };
    assert.equal(retried.status, "done");
    assert.deepEqual(
      sent.slice(-2).map((b) => b.idempotency_key),
      [second.writeId, second.writeId],
    );
  });
});

test("nothing still reportable: the pack's reply and no card; a collection not offered is refused unsent", async () => {
  await withServer(async (app) => {
    const card = (await chat(app, "My recycling wasn't collected")).writeRequest!;
    const notOffered = await confirm(app, card.writeId, "col-general-0");
    assert.equal(notOffered.statusCode, 400);
    const withAmount = await app.inject({
      method: "POST",
      url: `/v1/writes/${card.writeId}/confirm`,
      headers: { authorization: "Bearer demo-customer-001" },
      payload: { accountId: "col-food-1", amountMinorUnits: 100 },
    });
    assert.equal(withAmount.statusCode, 400, "a missed bin has no amount");
    assert.equal(sent.length, 0);

    collections = { "customer-001": ALEX_COLLECTIONS.slice(2) };
    const none = await chat(app, "My recycling wasn't collected");
    assert.equal(none.intent, "write");
    assert.equal(none.writeRequest, undefined);
    assert.equal(
      none.reply,
      "There's no collection of yours that can still be reported as missed. The council takes a report only for a short time after collection day.",
    );
  });
});

test("questions about missed bins still go to the FAQ; bin-day questions to the bin-day record", async () => {
  await withServer(async (app) => {
    for (const message of [
      "My bin wasn't emptied this week, how do I report it?",
      "How do I report a missed bin?",
      "What happens if my bin is missed?",
      "I've missed a council tax payment, what happens now?",
    ]) {
      const body = await chat(app, message);
      assert.notEqual(body.intent, "write", message);
      assert.equal(body.writeRequest, undefined, message);
    }
    assert.equal((await chat(app, "When is my next bin collection?")).intent, "record");
    assert.equal(sent.length, 0);
  });
});

test("the fictional council's own rule: a collection may be reported until the next working day", () => {
  assert.equal(nextWorkingDay("2026-11-27"), "2026-11-30", "a Friday's: the Monday");
  assert.equal(nextWorkingDay("2026-11-24"), "2026-11-25");
  const rounds = roundsFrom({ "customer-001": "Tuesday" }, "2026-11-26");
  assert.deepEqual(
    rounds["customer-001"]!.map((c) => [c.bins, c.collectionDate, c.reportableUntil]),
    [
      [rounds["customer-001"]![0]!.bins, "2026-11-24", "2026-11-25"],
      ["food waste", "2026-11-24", "2026-11-25"],
      [rounds["customer-001"]![2]!.bins, "2026-11-17", "2026-11-18"],
      ["food waste", "2026-11-17", "2026-11-18"],
    ],
  );
  assert.notEqual(rounds["customer-001"]![0]!.bins, rounds["customer-001"]![2]!.bins);
});
