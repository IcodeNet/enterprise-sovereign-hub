/**
 * The write service on a clock the test moves: a card that expires, a
 * server that stopped mid-request, and the window in which a retry may
 * still be sent. The route-level flow is in give-notice.test.ts.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { loadSampleData, savingsStore } from "@eunomia/tools";
import { domainPack, type DomainPack } from "../domain/domain-pack.js";
import { writeFor, writeSpecErrors } from "../domain/writes.js";
import type { WriteSink } from "../platform/tool-bindings.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import {
  OFFER_TTL_MS,
  RETRY_WINDOW_MS,
  STALE_SENDING_MS,
  WriteService,
  type WriteCard,
} from "./service.js";
import { noticePart, WRITE_KIND_CODE } from "./kinds.js";
import { JsonWriteRepository } from "./store.js";

const savings = domainPack("savings");
/** The signed-in customer, as web chat confirms (no partner). */
const SIGNED_IN = { customer: "signed_in" } as const;
const bound = () => true;

function fakeSink(answer: () => Promise<unknown>): WriteSink & { sent: number } {
  const sink = {
    sent: 0,
    bound: (write: string) => write === "giveNotice",
    undoable: () => false,
    send: async () => {
      sink.sent += 1;
      return { data: await answer(), origin: "platform.test.example" };
    },
  };
  return sink;
}

async function withService(
  answer: () => Promise<unknown>,
  run: (s: {
    service: WriteService;
    sink: ReturnType<typeof fakeSink>;
    clock: { now: number };
    card: () => Promise<WriteCard>;
    repository: JsonWriteRepository;
  }) => Promise<void>,
  options: { pack?: DomainPack; savings?: ReturnType<typeof savingsStore> } = {},
) {
  await withTempDir("eunomia-write-service-", async (dir) => {
    const clock = { now: Date.parse("2026-11-27T10:00:00Z") };
    const sink = fakeSink(answer);
    const repository = new JsonWriteRepository(join(dir, "writes.json"));
    const service = new WriteService(repository, {
      pack: options.pack ?? savings,
      sink,
      savingsFor: options.savings ? () => async () => options.savings! : null,
      now: () => clock.now,
      newId: () => randomUUID(),
    });
    const card = async () => {
      const offered = await service.offer({
        customerId: "customer-001",
        write: "giveNotice",
        traceId: "trace-1",
      });
      assert.equal(offered.kind, "card");
      return (offered as { card: WriteCard }).card;
    };
    await run({ service, sink, clock, card, repository });
  });
}

const done = async () => ({ status: "done", reference: "NTC-1" });

test("a card past its time cannot be confirmed, and nothing is sent", async () => {
  await withService(done, async ({ service, sink, clock, card }) => {
    const { writeId } = await card();
    clock.now += OFFER_TTL_MS + 1;
    const outcome = await service.confirm({
      customerId: "customer-001",
      writeId,
      accountId: "acc-2001",
      by: SIGNED_IN,
    });
    assert.equal(outcome.kind, "expired");
    assert.equal(sink.sent, 0);
  });
});

test("a server that stopped mid-request leaves it unconfirmed, and the retry carries on", async () => {
  await withService(done, async ({ service, sink, clock, card, repository }) => {
    const { writeId } = await card();
    // As a crash would leave it: claimed for sending, no answer saved.
    const record = (await repository.get(writeId))!;
    await repository.update(
      {
        ...record,
        status: "sending",
        accountId: "acc-2001",
        attempts: 1,
        firstSentAt: new Date(clock.now).toISOString(),
        lastSentAt: new Date(clock.now).toISOString(),
      },
      { status: "offered", attempts: 0 },
    );
    const waiting = await service.view("customer-001", writeId, SIGNED_IN);
    assert.equal(waiting?.status, "sending");
    clock.now += STALE_SENDING_MS + 1;
    const lost = await service.view("customer-001", writeId, SIGNED_IN);
    assert.equal(lost?.status, "unconfirmed");
    assert.match(lost?.message ?? "", /We could not confirm/);
    assert.equal(lost?.canConfirm, true);
    const retried = await service.confirm({
      customerId: "customer-001",
      writeId,
      accountId: "acc-2001",
      by: SIGNED_IN,
    });
    assert.equal(retried.kind === "view" && retried.view.status, "done");
    assert.equal(sink.sent, 1);
  });
});

test("an unconfirmed write is not sent again after the retry window", async () => {
  await withService(
    async () => {
      throw Object.assign(new Error("no answer"), { reason: "timeout" });
    },
    async ({ service, sink, clock, card }) => {
      const { writeId } = await card();
      const input = { customerId: "customer-001", writeId, accountId: "acc-2001", by: SIGNED_IN };
      const first = await service.confirm(input);
      assert.equal(first.kind === "view" && first.view.status, "unconfirmed");
      clock.now += RETRY_WINDOW_MS + 1;
      const late = await service.confirm(input);
      assert.equal(late.kind === "view" && late.view.canConfirm, false);
      assert.equal(sink.sent, 1);
    },
  );
});

test("an answer with more than it should have is read for its known fields only", async () => {
  await withService(
    async () => ({ status: "done", reference: "NTC-9", balance: 6500000, note: "<b>hi</b>" }),
    async ({ service, card, repository }) => {
      const { writeId } = await card();
      await service.confirm({
        customerId: "customer-001",
        writeId,
        accountId: "acc-2001",
        by: SIGNED_IN,
      });
      const record = await repository.get(writeId);
      assert.deepEqual(record?.result, { reference: "NTC-9" });
    },
  );
});

test("a refusal with a reason that is not one plain line is unconfirmed, never shown", async () => {
  await withService(
    async () => ({ status: "refused", reason: "line one\nline two" }),
    async ({ service, card }) => {
      const { writeId } = await card();
      const outcome = await service.confirm({
        customerId: "customer-001",
        writeId,
        accountId: "acc-2001",
        by: SIGNED_IN,
      });
      assert.equal(outcome.kind === "view" && outcome.view.status, "unconfirmed");
    },
  );
});

test("the savings pack's writes pass their check; a write the core cannot run, or a stray placeholder, fails", () => {
  assert.deepEqual(writeSpecErrors(savings), []);
  const broken = {
    ...savings,
    writes: {
      payBill: { ...savings.writes!.giveNotice! },
      giveNotice: { ...savings.writes!.giveNotice!, done: "Done {balance}" },
    },
  };
  assert.deepEqual(writeSpecErrors(broken), [
    "payBill: not a write the core can run (giveNotice, reportMissedBin)",
    "giveNotice.done: names {balance}, which it cannot use (account, amount, availableOn, reference)",
  ]);
});

test("the pack's phrases: requests to give notice match, questions about it do not", () => {
  for (const message of [
    "Give notice on my notice account",
    "I want to give notice",
    "Please give my notice on the 90-day saver",
    "I'd like to put in notice to withdraw",
    "Can you give notice on my account?",
  ]) {
    assert.equal(writeFor(message, savings, bound), "giveNotice", message);
  }
  for (const message of [
    "How do I give notice?",
    "How much notice do I need to give?",
    "When should I give notice?",
    "What happens if I give notice?",
    "Can I give notice online?",
    "Which account needs notice?",
  ]) {
    assert.equal(writeFor(message, savings, bound), null, message);
  }
  assert.equal(
    writeFor("Give notice", savings, () => false),
    null,
    "an unbound write is never offered",
  );
  assert.equal(writeFor("Give notice", domainPack("councils"), bound), null);
});

test("the part a bank allows: at least its smallest part, leaving what must stay; none if too small", () => {
  const terms = { minWithdrawalMinorUnits: 100000, minRemainingMinorUnits: 100000 };
  assert.deepEqual(noticePart(6500000, terms), { minMinorUnits: 100000, maxMinorUnits: 6400000 });
  assert.deepEqual(noticePart(200000, terms), { minMinorUnits: 100000, maxMinorUnits: 100000 });
  assert.equal(noticePart(199999, terms), null, "too small for any part: the whole only");
  assert.equal(noticePart(6500000, undefined), null, "the bank allows no part");
});

test("a bank that allows no part: the card offers the whole only, and a part is refused unsent", async () => {
  const data = loadSampleData();
  const wholeOnly = savingsStore({
    ...data,
    products: data.products.map(({ partialNotice: _terms, ...product }) => product),
  });
  await withService(
    done,
    async ({ service, sink, card }) => {
      const { writeId, options } = await card();
      assert.equal(options[0]!.part, null);
      assert.match(options[0]!.line, /^Withdraw the whole £65,000\.00\. It will be/);
      const outcome = await service.confirm({
        customerId: "customer-001",
        writeId,
        accountId: "acc-2001",
        by: SIGNED_IN,
        amountMinorUnits: 150000,
      });
      assert.deepEqual(outcome, { kind: "amount_invalid", part: null });
      assert.equal(sink.sent, 0);
    },
    { savings: wholeOnly },
  );
});

test("a pack with no wording for a part offers the whole only, whatever the bank allows", async () => {
  const { optionPart: _wording, ...giveNotice } = savings.writes!.giveNotice!;
  await withService(
    done,
    async ({ card }) => {
      const { options } = await card();
      assert.equal(options[0]!.part, null);
      assert.match(options[0]!.line, /^Withdraw the whole £65,000\.00\./);
    },
    { pack: { ...savings, writes: { giveNotice } } },
  );
});

test("the councils pack's missed-bin write passes its check; its phrases ask for the report, not about it", () => {
  const councils = domainPack("councils");
  assert.deepEqual(writeSpecErrors(councils), []);
  for (const message of [
    "My recycling wasn't collected",
    "My bin hasn't been emptied",
    "Our bins were not picked up today",
    "They missed my bin",
    "I want to report a missed collection",
    "The food waste was missed",
  ]) {
    assert.equal(writeFor(message, councils, bound), "reportMissedBin", message);
  }
  for (const message of [
    "How do I report a missed bin?",
    "My bin wasn't emptied this week, how do I report it?",
    "What happens if my bin is missed?",
    "When is my bin collected?",
    "I've missed a council tax payment, what happens now?",
  ]) {
    assert.equal(writeFor(message, councils, bound), null, message);
  }
});

test("a missed-bin card is read from the council's system only, and fails closed on an answer it cannot trust", async () => {
  const kind = WRITE_KIND_CODE.reportMissedBin!;
  const asOf = "2026-11-25";
  await assert.rejects(kind.options({ customerId: "customer-001", asOf }), /not bound/);
  const collection = {
    collectionId: "col-1",
    bins: "recycling",
    collectionDate: "2026-11-24",
    reportableUntil: "2026-11-25",
  };
  for (const broken of [
    { collections: [{ ...collection, bins: "recycling\nand more" }] },
    { collections: [{ ...collection, reportableUntil: "25/11/2026" }] },
    { collections: [{ ...collection, collectionId: "../other" }] },
    { nothing: true },
  ]) {
    await assert.rejects(
      kind.options({ customerId: "customer-001", asOf, read: async () => broken }),
      JSON.stringify(broken),
    );
  }
  const options = await kind.options({
    customerId: "customer-001",
    asOf,
    read: async () => ({ collections: [collection], extra: "ignored" }),
  });
  assert.deepEqual(options, [
    {
      accountId: "col-1",
      account: "Recycling",
      facts: { bins: "recycling", date: "24 November 2026", reportableUntil: "25 November 2026" },
    },
  ]);
  const late = await kind.options({
    customerId: "customer-001",
    asOf: "2026-11-26",
    read: async () => ({ collections: [collection] }),
  });
  assert.deepEqual(late, [], "past the council's last day: not offered");
});
