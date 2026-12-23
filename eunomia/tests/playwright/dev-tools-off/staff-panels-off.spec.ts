/**
 * The staff panels with developer tools off, as production runs by default
 * (E09, issue #10; doc 23, docs/industrialisation/23-e09-admin-portal-inventory.md,
 * section 3, item 1). Runs only in the "chromium-dev-tools-off" project,
 * against its own web server (built with NEXT_PUBLIC_EUNOMIA_DEV_TOOLS=off)
 * and its own API (EUNOMIA_DEV_TOOLS=off): see tests/playwright/e2e-servers.ts.
 *
 * It checks that no staff panel is drawn, that the developer routes behind
 * them answer 404 (not found) to a customer and a reviewer alike, so nobody
 * learns they exist, and that switching developer tools off does not loosen
 * the role checks on the routes that stay: a customer is still refused a
 * reviewer-only action. The page signs in as the default demo customer; with
 * developer tools off there is no token picker, so the reviewer appears only
 * in the calls made from the page.
 */
import { expect, test, type Page } from "@playwright/test";
import { DEFAULT_DEMO_BEARER_TOKEN } from "../../../apps/api/src/auth/demo-tokens.js";
import { ACTION_ROLES } from "../../../apps/api/src/auth/permissions.js";
import { devToolsOffApiUrl } from "../e2e-servers.js";

const CUSTOMER_TOKEN = DEFAULT_DEMO_BEARER_TOKEN;
const REVIEWER_TOKEN = "demo-reviewer-001";

async function statusFromPage(
  page: Page,
  call: { url: string; method?: string; token: string; body?: unknown },
): Promise<number> {
  return page.evaluate(async ({ url, method, token, body }) => {
    const response = await fetch(url, {
      method: method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return response.status;
  }, call);
}

test("no staff panel is drawn with developer tools off", async ({ page }) => {
  await page.goto("/chat");
  // The page has loaded and the customer can chat, so the panels' absence means something.
  await expect(page.getByPlaceholder("Ask Eunomia something")).toBeVisible();
  await expect(page.getByTestId("eunomia-welcome")).toContainText("Hello, Alex.");

  for (const testId of [
    "observability-pane",
    "policy-studio",
    "settings-panel",
    "partners-panel",
    "review-queue-panel",
    "installation-panel",
    "scenario-player-button",
    "demo-access-control",
    "customer-preview-switch",
  ]) {
    await expect(page.getByTestId(testId), testId).toHaveCount(0);
  }
});

test("the staff panels' routes answer 404 to a customer and a reviewer alike", async ({ page }) => {
  await page.goto("/chat");
  for (const token of [CUSTOMER_TOKEN, REVIEWER_TOKEN]) {
    for (const url of [
      // Through the web app, as the panels would call them.
      "/api/dev/policy",
      "/api/dev/settings",
      "/api/dev/partners",
      "/api/dev/review-queue",
      "/api/dev/installation",
      // Straight to the API.
      `${devToolsOffApiUrl}/v1/dev/policy`,
      `${devToolsOffApiUrl}/v1/dev/settings`,
      `${devToolsOffApiUrl}/v1/dev/partners`,
      `${devToolsOffApiUrl}/v1/dev/review-queue`,
      `${devToolsOffApiUrl}/v1/dev/installation`,
    ]) {
      expect(await statusFromPage(page, { url, token }), `${url} for ${token}`).toBe(404);
    }
  }
});

test("a reviewer-only action is still refused to a customer with developer tools off", async ({
  page,
}) => {
  await page.goto("/chat");
  // A made-up id: the role check comes before the record is looked up, so the customer gets 403.
  const status = await statusFromPage(page, {
    url: `${devToolsOffApiUrl}/v1/challenges/00000000-0000-4000-8000-000000000000/status`,
    method: "PATCH",
    token: CUSTOMER_TOKEN,
    body: { status: "in_review" },
  });
  expect(status).toBe(403);
  expect(ACTION_ROLES["challenge.setStatus"].role).toBe("reviewer");
});
