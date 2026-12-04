import { expect, test, type Page } from "@playwright/test";

/**
 * The rail once sat 4px from the message column, so it read as part of a
 * message rather than navigation. These checks pin the gap at the widths people
 * actually use: a desktop, a laptop, and the narrowest width that still shows
 * the rail (below 760px it is hidden).
 */
const MIN_GAP_PX = 24;

async function sendTurn(page: Page, message: string): Promise<void> {
  await page.getByPlaceholder("Ask Eunomia something").fill(message);
  await page.getByRole("button", { name: "Send" }).click();
}

for (const width of [1440, 1180, 900]) {
  test(`turn rail keeps a clear gap from the conversation at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/chat");

    const questions = ["What are my account balances?", "Check my protection"];
    for (const [index, question] of questions.entries()) {
      await sendTurn(page, question);
      await expect(page.getByTestId("eunomia-message")).toHaveCount((index + 1) * 2);
    }

    const rail = page.getByTestId("turn-rail");
    await expect(rail).toBeVisible();
    const railBox = await rail.boundingBox();
    // The column every message is laid out in; CSS modules hash the class name.
    const columnBox = await page.locator('[class*="threadMessages"]').boundingBox();
    expect(railBox).not.toBeNull();
    expect(columnBox).not.toBeNull();
    const gap = columnBox!.x - (railBox!.x + railBox!.width);
    expect(gap, `gap between rail and messages at ${width}px`).toBeGreaterThanOrEqual(MIN_GAP_PX);

    await rail.getByRole("button").first().hover();
    const card = page.getByRole("tooltip");
    await expect(card).toContainText(`Question 1 · Completed`);
    await expect(card).toContainText(questions[0]!);
  });
}
