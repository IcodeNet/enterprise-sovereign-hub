/**
 * The staff panels with developer tools off, as production runs by default
 * (E09, issue #10; doc 23, docs/industrialisation/23-e09-admin-portal-inventory.md,
 * section 3, items 1 and 9). Runs only in the "chromium-dev-tools-off" project,
 * against its own web server (built with NEXT_PUBLIC_EUNOMIA_DEV_TOOLS=off)
 * and its own API (EUNOMIA_DEV_TOOLS=off): see tests/playwright/e2e-servers.ts.
 *
 * It checks that the chat page draws no staff panel and no developer tool;
 * that the staff page, /admin, is served all the same: a reviewer reads the
 * Policy Studio, the Settings panel, the partner and key list and (since
 * 24 December 2026, the owner's decision) the reviewer queue there, and a
 * customer sees "Staff only" and none of them; that those four routes answer
 * a reviewer 200 and a customer 403, as with developer tools on, while the
 * developer-only Installation route still answers 404 to both; and that
 * switching developer tools off does not loosen the role checks.
 */
import { expect, test, type Page } from "@playwright/test";
import { DEFAULT_DEMO_BEARER_TOKEN } from "../../../apps/api/src/auth/demo-tokens.js";
import { ACTION_ROLES } from "../../../apps/api/src/auth/permissions.js";
import { devToolsOffApiUrl } from "../e2e-servers.js";
import { openStaffPage } from "../page-ready.js";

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

test("no staff panel is drawn in the chat with developer tools off", async ({ page }) => {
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
    "open-staff-page",
  ]) {
    await expect(page.getByTestId(testId), testId).toHaveCount(0);
  }
});

test("a reviewer reads the Policy Studio, the Settings panel, the partner list and the reviewer queue on /admin; no developer panel", async ({
  page,
}) => {
  await openStaffPage(page, REVIEWER_TOKEN);
  await expect(page.getByTestId("admin-page")).toHaveAttribute("data-access", "staff");

  for (const [panel, contents] of [
    ["policy-studio", "policy-studio-rules"],
    ["settings-panel", "settings-panel-values"],
    ["partners-panel", "partners-panel-values"],
    ["review-queue-panel", "review-queue-values"],
  ] as const) {
    await page.getByTestId(panel).locator(":scope > summary").click();
    await expect(page.getByTestId(panel).getByTestId(contents), panel).toBeVisible();
    await expect(page.getByTestId(panel).getByRole("alert"), panel).toHaveCount(0);
  }
  // The Policy Studio says the switch is off.
  await expect(page.getByTestId("policy-r9")).toContainText(/^Off:/);
  // The Installation panel is a developer tool: not drawn, as its route does not exist.
  await expect(page.getByTestId("admin-developer-panels")).toHaveCount(0);
  await expect(page.getByTestId("installation-panel")).toHaveCount(0);
});

test("a customer sees 'Staff only' on /admin and no staff panel", async ({ page }) => {
  await openStaffPage(page, CUSTOMER_TOKEN);
  await expect(page.getByTestId("admin-page")).toHaveAttribute("data-access", "not-staff");
  await expect(page.getByRole("heading", { name: "Staff only" })).toBeVisible();
  for (const testId of [
    "policy-studio",
    "settings-panel",
    "partners-panel",
    "review-queue-panel",
    "installation-panel",
  ]) {
    await expect(page.getByTestId(testId), testId).toHaveCount(0);
  }
});

test("the staff page's routes answer a reviewer 200 and a customer 403; the Installation route 404 to both", async ({
  page,
}) => {
  await page.goto("/chat");
  for (const url of [
    // Through the web app, as the panels call them.
    "/api/dev/policy",
    "/api/dev/settings",
    "/api/dev/partners",
    "/api/dev/review-queue",
    // Straight to the API.
    `${devToolsOffApiUrl}/v1/dev/policy`,
    `${devToolsOffApiUrl}/v1/dev/settings`,
    `${devToolsOffApiUrl}/v1/dev/partners`,
    `${devToolsOffApiUrl}/v1/dev/review-queue`,
  ]) {
    expect(await statusFromPage(page, { url, token: REVIEWER_TOKEN }), `${url} reviewer`).toBe(200);
    expect(await statusFromPage(page, { url, token: CUSTOMER_TOKEN }), `${url} customer`).toBe(403);
  }
  for (const token of [CUSTOMER_TOKEN, REVIEWER_TOKEN]) {
    for (const url of ["/api/dev/installation", `${devToolsOffApiUrl}/v1/dev/installation`]) {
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
