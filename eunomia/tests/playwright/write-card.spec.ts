import { expect, test, type Page } from "@playwright/test";

/**
 * The write card in the browser (docs/platform-tools.md, Writes). The API
 * under test binds no platform, so the chat reply and the confirm call are
 * answered here, in the shapes the API sends (apps/api/src/writes/
 * give-notice.test.ts runs them for real against a fictional platform).
 * What this checks is the page: the card, one press per request, the
 * platform's answer shown as given, and "Try again" only when no answer came.
 */
const WRITE_ID = "6f1d3c1e-8a7b-4c55-9a39-2f9d2c1b7e01";
const card = {
  writeId: WRITE_ID,
  write: "giveNotice",
  title: "Give notice",
  offer: "Choose the account and press Give notice. Nothing is sent to your account until you do.",
  legend: "Account",
  options: [
    {
      accountId: "acc-2001",
      account: "Harborview Savings · 90-Day Notice Saver",
      line: "Withdraw the whole £65,000.00. It will be available from 25 February 2027.",
      part: null as null | {
        minMinorUnits: number;
        maxMinorUnits: number;
        wholeMinorUnits: number;
      },
    },
  ],
  confirmLabel: "Give notice",
  warning: "Once notice is given, it can't be cancelled here.",
  expiresAt: "2099-01-01T00:00:00.000Z",
};

async function offerCard(page: Page, offered = card) {
  await page.route("**/api/chat", (route) =>
    route.fulfill({
      json: {
        reply: card.offer,
        outcome: "reply_served",
        intent: "write",
        classifier: "rule+write",
        policy: { decision: "allow" },
        toolCalled: "giveNotice",
        toolResult: null,
        hints: [],
        traceId: "trace-write-1",
        writeRequest: offered,
      },
    }),
  );
  await page.goto("/chat");
  await page.getByPlaceholder("Ask Eunomia something").fill("Give notice on my notice account");
  await page.getByRole("button", { name: "Send" }).click();
  return page.getByTestId("write-card");
}

test("the write card sends one press, and shows the platform's answer", async ({ page }) => {
  const presses: unknown[] = [];
  await page.route(`**/api/writes/${WRITE_ID}/confirm`, async (route) => {
    presses.push(route.request().postDataJSON());
    await route.fulfill({
      json: {
        writeId: WRITE_ID,
        write: "giveNotice",
        status: "done",
        accountId: "acc-2001",
        message:
          "Notice given on Harborview Savings · 90-Day Notice Saver. Your money will be available from 25 February 2027. Reference NTC-6F1D3C1E.",
        canConfirm: false,
      },
    });
  });
  const writeCard = await offerCard(page);
  await expect(writeCard).toContainText("Harborview Savings · 90-Day Notice Saver");
  await expect(writeCard).toContainText("Once notice is given, it can't be cancelled here.");
  await expect(writeCard.getByRole("group", { name: "Account" })).toBeVisible();
  // The only account is chosen already; nothing is sent until the press.
  await expect(writeCard.getByRole("radio")).toBeChecked();
  expect(presses).toHaveLength(0);

  await writeCard.getByRole("button", { name: "Give notice" }).click();
  await expect(writeCard.getByTestId("write-outcome")).toHaveAttribute("data-status", "done");
  await expect(writeCard.getByTestId("write-outcome")).toContainText("Reference NTC-6F1D3C1E");
  await expect(writeCard.getByRole("button", { name: "Sent" })).toBeDisabled();
  expect(presses).toEqual([{ accountId: "acc-2001" }]);
});

test("no answer is never shown as done; Try again sends the same request", async ({ page }) => {
  let presses = 0;
  await page.route(`**/api/writes/${WRITE_ID}/confirm`, async (route) => {
    presses += 1;
    if (presses === 1) return route.abort("connectionreset");
    return route.fulfill({
      json: {
        writeId: WRITE_ID,
        write: "giveNotice",
        status: "done",
        accountId: "acc-2001",
        message: "Notice given on Harborview Savings · 90-Day Notice Saver. Reference NTC-1.",
        canConfirm: false,
      },
    });
  });
  const writeCard = await offerCard(page);
  await writeCard.getByRole("button", { name: "Give notice" }).click();
  const outcome = writeCard.getByTestId("write-outcome");
  await expect(outcome).toHaveAttribute("data-status", "unconfirmed");
  await expect(outcome).toContainText("we don't know whether this was sent");
  await expect(outcome).not.toContainText("Notice given");

  await writeCard.getByRole("button", { name: "Try again" }).click();
  await expect(outcome).toHaveAttribute("data-status", "done");
  expect(presses).toBe(2);
});

test("where the bank allows part, the amount is checked before the press, and sent with it", async ({
  page,
}) => {
  const presses: unknown[] = [];
  await page.route(`**/api/writes/${WRITE_ID}/confirm`, async (route) => {
    presses.push(route.request().postDataJSON());
    await route.fulfill({
      json: {
        writeId: WRITE_ID,
        write: "giveNotice",
        status: "done",
        accountId: "acc-2001",
        amountMinorUnits: 150000,
        message:
          "Notice given on Harborview Savings · 90-Day Notice Saver to withdraw £1,500.00. Your money will be available from 25 February 2027. Reference NTC-1.",
        canConfirm: false,
      },
    });
  });
  const option = card.options[0]!;
  const writeCard = await offerCard(page, {
    ...card,
    options: [
      {
        ...option,
        line: "Withdraw the whole £65,000.00, or part of it: from £1,000.00 up to £64,000.00. It will be available from 25 February 2027.",
        part: { minMinorUnits: 100000, maxMinorUnits: 6400000, wholeMinorUnits: 6500000 },
      },
    ],
  });
  const amount = writeCard.getByTestId("write-amount");
  // The whole is chosen until the customer says otherwise.
  await expect(amount.getByRole("radio", { name: "The whole £65,000.00" })).toBeChecked();
  await amount.getByRole("radio", { name: /Part of it/ }).check();
  const box = amount.getByRole("textbox", { name: "Amount in pounds" });
  await box.fill("999");
  await expect(amount.getByRole("alert")).toHaveText("Choose from £1,000.00 to £64,000.00.");
  await expect(writeCard.getByRole("button", { name: "Give notice" })).toBeDisabled();
  await box.fill("1,500");
  await expect(amount.getByRole("alert")).toHaveCount(0);
  await writeCard.getByRole("button", { name: "Give notice" }).click();
  await expect(writeCard.getByTestId("write-outcome")).toContainText("to withdraw £1,500.00");
  // Sent: the amount can no longer be changed.
  await expect(box).toBeDisabled();
  expect(presses).toEqual([{ accountId: "acc-2001", amountMinorUnits: 150000 }]);
});

test("a council's missed-bin card: the resident picks the collection, and nothing is sent before the press", async ({
  page,
}) => {
  const presses: unknown[] = [];
  await page.route(`**/api/writes/${WRITE_ID}/confirm`, async (route) => {
    presses.push(route.request().postDataJSON());
    await route.fulfill({
      json: {
        writeId: WRITE_ID,
        write: "reportMissedBin",
        status: "done",
        accountId: "col-food-1",
        amountMinorUnits: null,
        message:
          "Your missed food waste collection from 24 November 2026 has been reported. Reference MB-6F1D3C1E.",
        canConfirm: false,
      },
    });
  });
  const writeCard = await offerCard(page, {
    ...card,
    write: "reportMissedBin",
    title: "Report a missed bin",
    offer:
      "Choose the collection that was missed and press Report missed bin. Nothing is sent to the council until you do.",
    legend: "Collection",
    options: [
      {
        accountId: "col-recycling-1",
        account: "Recycling",
        line: "Due on 24 November 2026. You can report it until 25 November 2026.",
        part: null,
      },
      {
        accountId: "col-food-1",
        account: "Food waste",
        line: "Due on 24 November 2026. You can report it until 25 November 2026.",
        part: null,
      },
    ],
    confirmLabel: "Report missed bin",
    warning: "Once a missed bin is reported, the report can't be withdrawn here.",
  });
  const collections = writeCard.getByRole("group", { name: "Collection" });
  await expect(collections.getByRole("radio")).toHaveCount(2);
  // Two collections: nothing is chosen for the resident, so the button waits.
  const button = writeCard.getByRole("button", { name: "Report missed bin" });
  await expect(button).toBeDisabled();
  await expect(writeCard.getByTestId("write-amount")).toHaveCount(0);
  await collections.getByRole("radio", { name: /Food waste/ }).check();
  await button.click();
  await expect(writeCard.getByTestId("write-outcome")).toContainText("Reference MB-6F1D3C1E");
  await expect(collections.getByRole("radio", { name: /Recycling/ })).toBeDisabled();
  expect(presses).toEqual([{ accountId: "col-food-1" }]);
});
