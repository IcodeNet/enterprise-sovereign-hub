/**
 * Giving notice end to end (docs/platform-tools.md, Writes): the real chat
 * route shows the card, the real confirm route sends one signed request to
 * the fictional savings platform (dev/savings-platform.ts) on loopback, and
 * the customer is told the platform's answer, never more.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { in90Days, withHarness, type Harness } from "./test-savings-platform.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule";

interface ChatBody {
  intent: string;
  reply: string;
  toolCalled: string | null;
  writeRequest?: {
    writeId: string;
    title: string;
    options: Array<{
      accountId: string;
      account: string;
      line: string;
      part: { minMinorUnits: number; maxMinorUnits: number; wholeMinorUnits: number } | null;
    }>;
    confirmLabel: string;
    warning: string | null;
  };
}

const chat = async (h: Harness, message: string, token = "demo-customer-001") =>
  (
    await h.app.inject({
      method: "POST",
      url: "/v1/chat",
      headers: { authorization: `Bearer ${token}` },
      payload: { message },
    })
  ).json() as ChatBody;

const confirm = (
  h: Harness,
  writeId: string,
  accountId: string,
  token = "demo-customer-001",
  amountMinorUnits?: number,
) =>
  h.app.inject({
    method: "POST",
    url: `/v1/writes/${writeId}/confirm`,
    headers: { authorization: `Bearer ${token}` },
    payload: { accountId, ...(amountMinorUnits !== undefined ? { amountMinorUnits } : {}) },
  });
const confirmPart = (h: Harness, writeId: string, amountMinorUnits: number) =>
  confirm(h, writeId, "acc-2001", "demo-customer-001", amountMinorUnits);

test("asking to give notice shows a card of the customer's notice accounts, and sends nothing", async () => {
  await withHarness(async (h) => {
    const body = await chat(h, "I'd like to give notice on my notice account");
    assert.equal(body.intent, "write");
    assert.equal(body.toolCalled, "giveNotice");
    assert.match(body.reply, /Nothing is sent to your account until you do/);
    const card = body.writeRequest!;
    assert.equal(card.title, "Give notice");
    assert.deepEqual(
      card.options.map((o) => [o.accountId, o.account, o.line]),
      [
        [
          "acc-2001",
          "Harborview Savings · 90-Day Notice Saver",
          `Withdraw the whole £65,000.00, or part of it: from £1,000.00 up to £64,000.00. It will be available from ${in90Days}.`,
        ],
      ],
    );
    // The bank's own terms (products.json, partialNotice): £1,000 at least, £1,000 left in.
    assert.deepEqual(card.options[0]!.part, {
      minMinorUnits: 100000,
      maxMinorUnits: 6400000,
      wholeMinorUnits: 6500000,
    });
    assert.equal(card.warning, "Once notice is given, it can't be cancelled here.");
    assert.equal(h.sent.length, 0, "showing the card sends nothing");
  });
});

test("a platform that can undo a notice shows no warning", async () => {
  await withHarness(
    async (h) => {
      const body = await chat(h, "Give notice on my 90-day account");
      assert.equal(body.writeRequest?.warning, null);
    },
    { undoable: true },
  );
});

test("confirming sends one signed request with the card's key, and the reply is the platform's answer", async () => {
  await withHarness(async (h) => {
    const { writeRequest } = await chat(h, "Please give notice on my notice account");
    const response = await confirm(h, writeRequest!.writeId, "acc-2001");
    assert.equal(response.statusCode, 200);
    const view = response.json() as { status: string; message: string; canConfirm: boolean };
    assert.equal(view.status, "done");
    assert.equal(view.canConfirm, false);
    const reference = `NTC-${writeRequest!.writeId.replaceAll("-", "").slice(0, 8).toUpperCase()}`;
    assert.equal(
      view.message,
      `Notice given on Harborview Savings · 90-Day Notice Saver to withdraw £65,000.00. Your money will be available from ${in90Days}. Reference ${reference}.`,
    );
    assert.deepEqual(h.sent, [
      {
        tool: "giveNotice",
        customer_id: "customer-001",
        account_id: "acc-2001",
        idempotency_key: writeRequest!.writeId,
      },
    ]);
  });
});

test("a double press, even at the same moment, sends one request", async () => {
  await withHarness(async (h) => {
    const { writeRequest } = await chat(h, "give notice on my notice account");
    const id = writeRequest!.writeId;
    const both = await Promise.all([confirm(h, id, "acc-2001"), confirm(h, id, "acc-2001")]);
    assert.equal(h.sent.length, 1);
    const again = await confirm(h, id, "acc-2001");
    assert.equal((again.json() as { status: string }).status, "done");
    assert.equal(h.sent.length, 1, "a press after done sends nothing");
    assert.ok(both.every((r) => r.statusCode === 200));
  });
});

test("an answer we cannot trust is never 'done'; trying again sends the same key and gets the one result", async () => {
  await withHarness(async (h) => {
    const { writeRequest } = await chat(h, "give notice on my notice account");
    const id = writeRequest!.writeId;
    h.failNext("lost");
    const first = (await confirm(h, id, "acc-2001")).json() as {
      status: string;
      message: string;
      canConfirm: boolean;
    };
    assert.equal(first.status, "unconfirmed");
    assert.match(first.message, /We could not confirm that notice was given/);
    assert.doesNotMatch(first.message, /Notice given/);
    assert.equal(first.canConfirm, true);
    // The platform did act; the retry carries the same key, so it answers with that one notice.
    const second = (await confirm(h, id, "acc-2001")).json() as { status: string };
    assert.equal(second.status, "done");
    assert.equal(h.notice.given.size, 1);
    assert.deepEqual(
      h.sent.map((b) => b.idempotency_key),
      [id, id],
    );
    // A retry is the same request only: another account is refused.
    h.failNext("down");
    const { writeRequest: other } = await chat(h, "give notice on my notice account");
    await confirm(h, other!.writeId, "acc-2001");
    const switched = await confirm(h, other!.writeId, "acc-9999");
    assert.equal(switched.statusCode, 409);
  });
});

test("a platform that is down leaves the write unconfirmed, and says so", async () => {
  await withHarness(async (h) => {
    const { writeRequest } = await chat(h, "give notice on my notice account");
    h.failNext("down");
    const view = (await confirm(h, writeRequest!.writeId, "acc-2001")).json() as {
      status: string;
    };
    assert.equal(view.status, "unconfirmed");
    assert.equal(h.notice.given.size, 0);
  });
});

test("the platform's refusal is the result, in its own words", async () => {
  await withHarness(async (h) => {
    const first = await chat(h, "give notice on my notice account");
    await confirm(h, first.writeRequest!.writeId, "acc-2001");
    const second = await chat(h, "give notice on my notice account");
    const view = (await confirm(h, second.writeRequest!.writeId, "acc-2001")).json() as {
      status: string;
      message: string;
    };
    assert.equal(view.status, "refused");
    assert.equal(
      view.message,
      "Notice was not given on Harborview Savings · 90-Day Notice Saver. The reason given: Notice has already been given on this account.",
    );
  });
});

test("only the card's own customer can confirm it, and only for an account it offered", async () => {
  await withHarness(async (h) => {
    const { writeRequest } = await chat(h, "give notice on my notice account");
    const id = writeRequest!.writeId;
    assert.equal((await confirm(h, id, "acc-2001", "demo-customer-006")).statusCode, 404);
    assert.equal((await confirm(h, id, "acc-2001", "demo-reviewer-001")).statusCode, 403);
    assert.equal((await confirm(h, id, "acc-1001")).statusCode, 400);
    assert.equal(h.sent.length, 0);
    const seen = await h.app.inject({
      method: "GET",
      url: `/v1/writes/${id}`,
      headers: { authorization: "Bearer demo-customer-006" },
    });
    assert.equal(seen.statusCode, 404);
  });
});

test("a customer with no notice account is told so, with no card", async () => {
  await withHarness(async (h) => {
    const body = await chat(h, "give notice on my account", "demo-customer-002");
    assert.equal(body.intent, "write");
    assert.equal(body.reply, "You don't have a notice account, so there's no notice to give.");
    assert.equal(body.writeRequest, undefined);
  });
});

test("a question about notice is not a request to give it", async () => {
  await withHarness(async (h) => {
    for (const message of [
      "How much notice do I need to give?",
      "What happens when I give notice?",
      "Can I give notice now and change my mind?",
      "Should I give notice on my notice account?",
    ]) {
      const body = await chat(h, message);
      assert.notEqual(body.intent, "write", message);
      assert.equal(body.writeRequest, undefined, message);
    }
    assert.equal(h.sent.length, 0);
  });
});

test("typing 'yes, do it' after the card is a new turn, never a confirmation", async () => {
  await withHarness(async (h) => {
    await chat(h, "give notice on my notice account");
    await chat(h, "Yes, do it");
    await chat(h, "I confirm");
    assert.equal(h.sent.length, 0);
  });
});

test("notice on part of the balance sends the part, and the reply names it", async () => {
  await withHarness(async (h) => {
    const { writeRequest } = await chat(h, "give notice on my notice account");
    const response = await confirmPart(h, writeRequest!.writeId, 150000);
    assert.equal(response.statusCode, 200);
    const view = response.json() as { status: string; message: string; amountMinorUnits: number };
    assert.equal(view.status, "done");
    assert.equal(view.amountMinorUnits, 150000);
    assert.match(view.message, /to withdraw £1,500\.00\. Your money will be available from/);
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0]!.amount_minor_units, 150000);
  });
});

test("the whole balance, chosen as an amount, is sent as the whole", async () => {
  await withHarness(async (h) => {
    const { writeRequest } = await chat(h, "give notice on my notice account");
    const view = (await confirmPart(h, writeRequest!.writeId, 6500000)).json() as {
      status: string;
      amountMinorUnits: number | null;
    };
    assert.equal(view.status, "done");
    assert.equal(view.amountMinorUnits, null);
    assert.equal("amount_minor_units" in h.sent[0]!, false);
  });
});

test("a part outside the bank's limits is refused here, and nothing is sent", async () => {
  await withHarness(async (h) => {
    const { writeRequest } = await chat(h, "give notice on my notice account");
    const id = writeRequest!.writeId;
    // Below the smallest part; and one that would leave less than £1,000 in the account.
    for (const amount of [50000, 6450000, 9900000]) {
      const response = await confirmPart(h, id, amount);
      assert.equal(response.statusCode, 400, String(amount));
      assert.deepEqual((response.json() as { part: unknown }).part, {
        minMinorUnits: 100000,
        maxMinorUnits: 6400000,
      });
    }
    // Not a whole number of pence, or not a number: the request itself is invalid.
    for (const amount of [1500.5, -100, 0]) {
      assert.equal((await confirmPart(h, id, amount)).statusCode, 400, String(amount));
    }
    assert.equal(h.sent.length, 0);
    // The card is still there to press, with an amount it offered.
    assert.equal(((await confirmPart(h, id, 100000)).json() as { status: string }).status, "done");
  });
});

test("a 'done' that does not confirm the part asked for is unconfirmed, never done", async () => {
  await withHarness(async (h) => {
    const { writeRequest } = await chat(h, "give notice on my notice account");
    h.failNext("noEcho");
    const view = (await confirmPart(h, writeRequest!.writeId, 200000)).json() as {
      status: string;
      message: string;
      canConfirm: boolean;
    };
    assert.equal(view.status, "unconfirmed");
    assert.match(
      view.message,
      /We could not confirm that notice was given .* to withdraw £2,000\.00/,
    );
    assert.equal(view.canConfirm, true);
    // The platform kept the key: trying again gets its one answer, this time with the part.
    const again = (await confirmPart(h, writeRequest!.writeId, 200000)).json() as {
      status: string;
    };
    assert.equal(again.status, "done");
    assert.equal(h.notice.given.size, 1);
  });
});

test("an unconfirmed part may be tried again only for the same amount", async () => {
  await withHarness(async (h) => {
    const { writeRequest } = await chat(h, "give notice on my notice account");
    const id = writeRequest!.writeId;
    h.failNext("down");
    await confirmPart(h, id, 300000);
    assert.equal((await confirmPart(h, id, 400000)).statusCode, 409);
    assert.equal((await confirm(h, id, "acc-2001")).statusCode, 409, "nor as the whole");
    assert.equal(h.sent.length, 1);
    const retried = (await confirmPart(h, id, 300000)).json() as { status: string };
    assert.equal(retried.status, "done");
    assert.deepEqual(
      h.sent.map((b) => b.amount_minor_units),
      [300000, 300000],
    );
  });
});
