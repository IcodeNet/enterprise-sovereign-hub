/**
 * Pins today's confirmation-card rules (E04, policy engine, issue #5), from
 * service.ts: who may confirm a change to an account, for how long, and what
 * an answer from the platform can end as, and which caller (the signed-in
 * customer in web chat, or a partner's key on the public API) may reach a
 * card. This test documents the rules; it
 * does not change them. The inventory is
 * docs/industrialisation/14-e04-policy-inventory.md (R7). The fuller cases
 * (a stopped server, the retry window, untrusted answers) are in
 * service.test.ts.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { domainPack } from "../domain/domain-pack.js";
import type { WriteSink } from "../platform/tool-bindings.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import {
  OFFER_TTL_MS,
  RETRY_WINDOW_MS,
  STALE_SENDING_MS,
  WriteService,
  type WriteCaller,
} from "./service.js";
import { JsonWriteRepository } from "./store.js";

/** The customer's own web chat: reaches every write of theirs. */
const WEB_CHAT: WriteCaller = { customer: "signed_in" };

async function withCard(
  answer: unknown,
  run: (s: {
    service: WriteService;
    sent: () => number;
    clock: { now: number };
    writeId: string;
  }) => Promise<void>,
  /** The partner whose conversation shows the card (public API); absent: web chat. */
  partnerId?: string,
) {
  await withTempDir("eunomia-write-rules-", async (dir) => {
    const clock = { now: Date.parse("2026-12-13T10:00:00Z") };
    let sent = 0;
    const sink: WriteSink = {
      bound: (write: string) => write === "giveNotice",
      undoable: () => false,
      send: async () => {
        sent += 1;
        return { data: answer, origin: "platform.test.example" };
      },
    } as unknown as WriteSink;
    const service = new WriteService(new JsonWriteRepository(join(dir, "writes.json")), {
      pack: domainPack("savings"),
      sink,
      savingsFor: null,
      now: () => clock.now,
      newId: () => randomUUID(),
    });
    const offered = await service.offer({
      customerId: "customer-001",
      write: "giveNotice",
      traceId: "trace-1",
      ...(partnerId !== undefined ? { partnerId } : {}),
    });
    assert.equal(offered.kind, "card");
    const { writeId } = (offered as { card: { writeId: string } }).card;
    await run({ service, sent: () => sent, clock, writeId });
  });
}

test("card rules today: the time limits", () => {
  assert.equal(OFFER_TTL_MS, 15 * 60_000, "a card can be confirmed for 15 minutes");
  assert.equal(STALE_SENDING_MS, 30_000, "a send with no answer after 30 s reads as unconfirmed");
  assert.equal(RETRY_WINDOW_MS, 24 * 60 * 60_000, "an unconfirmed send may be repeated for 24 h");
});

test("card rules today: only the customer the card was offered to can confirm it", async () => {
  await withCard({ status: "done", reference: "NTC-1" }, async ({ service, sent, writeId }) => {
    const outcome = await service.confirm({
      customerId: "customer-002",
      writeId,
      accountId: "acc-2001",
      by: WEB_CHAT,
    });
    assert.equal(outcome.kind, "not_found");
    assert.equal(sent(), 0);
  });
});

test("card rules today: a card reaches only the channel that showed it (issue #47)", async () => {
  // Shown in partner-a's conversation: partner-a's keys reach it, another
  // partner's key reads it as missing. The signed-in customer reaches every
  // write of their own in web chat, whichever channel showed the card.
  const rows: Array<[string | undefined, WriteCaller, string]> = [
    ["partner-a", { partnerId: "partner-b" }, "not_found"],
    ["partner-a", { partnerId: "partner-a" }, "done"],
    ["partner-a", WEB_CHAT, "done"],
    // Shown in web chat: no partner reaches it; the signed-in customer does.
    [undefined, { partnerId: "partner-a" }, "not_found"],
    [undefined, WEB_CHAT, "done"],
  ];
  for (const [shownBy, by, expected] of rows) {
    await withCard(
      { status: "done", reference: "NTC-1" },
      async ({ service, sent, writeId }) => {
        const outcome = await service.confirm({
          customerId: "customer-001",
          writeId,
          accountId: "acc-2001",
          by,
        });
        const label = JSON.stringify({ shownBy, by });
        const got =
          outcome.kind === "not_found"
            ? "not_found"
            : ((outcome as { view?: { status: string } }).view?.status ?? outcome.kind);
        assert.equal(got, expected, label);
        if (expected === "not_found") {
          assert.equal(sent(), 0, label);
          assert.equal(await service.view("customer-001", writeId, by), null, label);
        }
      },
      shownBy,
    );
  }
});

test("card rules today: a card past its time is not sent", async () => {
  await withCard(
    { status: "done", reference: "NTC-1" },
    async ({ service, sent, clock, writeId }) => {
      clock.now += OFFER_TTL_MS + 1;
      const outcome = await service.confirm({
        customerId: "customer-001",
        writeId,
        accountId: "acc-2001",
        by: WEB_CHAT,
      });
      assert.equal(outcome.kind, "expired");
      assert.equal(sent(), 0);
    },
  );
});

test("card rules today: the platform's answer ends the write done, refused or unconfirmed", async () => {
  const rows: Array<[unknown, string]> = [
    [{ status: "done", reference: "NTC-1" }, "done"],
    [{ status: "refused", reason: "The account is closed." }, "refused"],
    // Anything the service cannot read is never shown as done.
    [{ status: "maybe" }, "unconfirmed"],
  ];
  for (const [answer, status] of rows) {
    await withCard(answer, async ({ service, writeId }) => {
      const outcome = await service.confirm({
        customerId: "customer-001",
        writeId,
        accountId: "acc-2001",
        by: WEB_CHAT,
      });
      assert.equal(
        (outcome as { view?: { status: string } }).view?.status,
        status,
        JSON.stringify(answer),
      );
    });
  }
});
