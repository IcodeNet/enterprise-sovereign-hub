/**
 * The browser role matrix for the staff panels (E09, issue #10; doc 23,
 * docs/industrialisation/23-e09-admin-portal-inventory.md, section 3, item 1).
 *
 * The API's own role matrix (apps/api/src/auth/route-role-matrix.test.ts)
 * checks every route against every role without a browser. This file checks
 * the same rules where a person meets them, with developer tools on, signed
 * in once as the demo customer and once as the demo reviewer (the two roles
 * in apps/api/src/auth/identity.ts). It checks:
 *  - what each role sees on the staff page, /admin (doc 23, section 3, item
 *    9): a reviewer sees the Policy Studio, the Settings panel, the partner
 *    and key list and, as developer tools are on, the Installation panel; a
 *    customer, or nobody signed in, sees "Staff only" and none of them;
 *  - that the chat page's developer view no longer draws those panels, but
 *    links to /admin, and still has the Scenario Player;
 *  - that a customer cannot take a reviewer-only action by calling the
 *    routes from the page itself, and that nothing changes when refused;
 *  - that a reviewer can take each of those actions from the same page, so
 *    the customer's refusals come from the role check, not from a broken
 *    route or the browser's cross-site rules.
 *
 * "Reviewer-only actions" are read from ACTION_ROLES (apps/api/src/auth/
 * permissions.ts), so a new reviewer-only action fails this file until it is
 * added to REVIEWER_ACTION_CALLS below.
 *
 * With developer tools off, see dev-tools-off/staff-panels-off.spec.ts.
 * Nothing here calls a model: the API under test runs offline.
 */
import { expect, test, type Page } from "@playwright/test";
import { DEFAULT_DEMO_BEARER_TOKEN } from "../../apps/api/src/auth/demo-tokens.js";
import { ACTION_ROLES } from "../../apps/api/src/auth/permissions.js";
import { apiUrl } from "./e2e-servers.js";
import { openStaffPage } from "./page-ready.js";

/** The demo sign-in tokens (demo-tokens.ts): a customer and a reviewer. */
const CUSTOMER_TOKEN = DEFAULT_DEMO_BEARER_TOKEN;
const REVIEWER_TOKEN = "demo-reviewer-001";

type CallResult = { status: number; body: unknown };

/**
 * Calls a route with fetch from inside the page, as the page's own code or a
 * person typing in the browser's console would: same origin rules, same
 * browser. A thrown error (for example a request the browser blocked) fails
 * the test with its message, so a refusal is never mistaken for a block.
 */
async function callFromPage(
  page: Page,
  call: { url: string; method?: string; token: string; body?: unknown },
): Promise<CallResult> {
  return page.evaluate(async ({ url, method, token, body }) => {
    const response = await fetch(url, {
      method: method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: keep the text.
    }
    return { status: response.status, body: parsed };
  }, call);
}

async function sendTurn(page: Page, message: string): Promise<void> {
  await page.getByPlaceholder("Ask Eunomia something").fill(message);
  await page.getByRole("button", { name: "Send" }).click();
}

async function openPanel(page: Page, testId: string): Promise<void> {
  await page.getByTestId(testId).locator(":scope > summary").click();
}

/** The reviewer-only actions in ACTION_ROLES, read from the code. */
const REVIEWER_ACTIONS = Object.entries(ACTION_ROLES)
  .filter(([, rule]) => rule.role === "reviewer")
  .map(([action]) => action);

/**
 * Each reviewer-only action, as the call that performs it. The ids are those
 * of a real approval and a real challenge the customer made in the test.
 */
const REVIEWER_ACTION_CALLS: Record<
  string,
  (ids: { approvalId: string; challengeId: string }) => {
    url: string;
    method: string;
    body?: unknown;
  }
> = {
  "approval.decide": ({ approvalId }) => ({
    url: `${apiUrl}/v1/approvals/${approvalId}/decision`,
    method: "POST",
    body: { decision: "rejected" },
  }),
  "challenge.setStatus": ({ challengeId }) => ({
    url: `${apiUrl}/v1/challenges/${challengeId}/status`,
    method: "PATCH",
    body: { status: "in_review" },
  }),
  "policy.view": () => ({ url: `${apiUrl}/v1/dev/policy`, method: "GET" }),
};

test("every reviewer-only action in the role rules has a call in this test", () => {
  expect(Object.keys(REVIEWER_ACTION_CALLS).sort()).toEqual([...REVIEWER_ACTIONS].sort());
});

test("a reviewer reads today's rules in the Policy Studio, with every reviewer-only action listed, the Settings panel, the partner list and the Installation panel on /admin", async ({
  page,
}) => {
  await openStaffPage(page, REVIEWER_TOKEN);
  await expect(page.getByTestId("admin-page")).toHaveAttribute("data-access", "staff");
  await expect(page.getByTestId("admin-staff-only")).toHaveCount(0);

  await openPanel(page, "policy-studio");
  const studio = page.getByTestId("policy-studio");
  await expect(studio.getByTestId("policy-studio-rules")).toBeVisible();
  await expect(studio.getByRole("alert")).toHaveCount(0);
  const roles = studio.getByTestId("policy-r3");
  for (const action of REVIEWER_ACTIONS) {
    await expect(roles.locator("li").filter({ hasText: `${action}:` })).toContainText(
      "Only a reviewer",
    );
  }
  await expect(studio.getByTestId("policy-r9")).toContainText(/^On:/);
  await expect(studio.getByTestId("policy-r9")).toContainText(
    "The staff page's 6 reviewer-only routes are served with developer tools on or off.",
  );

  // The Settings panel: the settings in force, each with its label, read only.
  await openPanel(page, "settings-panel");
  const settings = page.getByTestId("settings-panel");
  await expect(settings.getByTestId("settings-panel-values")).toBeVisible();
  await expect(settings.getByRole("alert")).toHaveCount(0);
  await expect(settings.getByTestId("setting-database")).toContainText("Database configured");
  await expect(settings.getByTestId("setting-strict-audit")).toContainText("Strict audit outcomes");
  await expect(settings.getByTestId("setting-build")).toContainText("Build version");

  // The partner and key list. The test API has no database, so no public API: the
  // empty state says so (the lists themselves are tested in the API's and web app's
  // unit tests, on the memory and PostgreSQL stores).
  await openPanel(page, "partners-panel");
  const partners = page.getByTestId("partners-panel");
  await expect(partners.getByTestId("partners-panel-values")).toBeVisible();
  await expect(partners.getByRole("alert")).toHaveCount(0);
  await expect(partners.getByTestId("partners-panel-empty")).toContainText(
    "No partners: this server has no public API",
  );

  // The reviewer queue (doc 23, item 5; on /admin since 24 December 2026). The two
  // lists are tested with records in the API's and web app's unit tests.
  await openPanel(page, "review-queue-panel");
  const queue = page.getByTestId("review-queue-panel");
  await expect(queue.getByTestId("review-queue-values")).toBeVisible();
  await expect(queue.getByRole("alert")).toHaveCount(0);

  // Developer tools are on in this project, so the Installation panel is there too.
  await expect(page.getByTestId("admin-developer-panels")).toBeVisible();
  await openPanel(page, "installation-panel");
  await expect(page.getByTestId("installation-folders")).toBeVisible();
});

test("a customer, or nobody signed in, sees 'Staff only' on /admin and no staff panel", async ({
  page,
}) => {
  // Nobody signed in (sign-in is off on the test servers, so no token given yet).
  await openStaffPage(page);
  await expect(page.getByTestId("admin-page")).toHaveAttribute("data-access", "needs-token");
  await expect(page.getByRole("heading", { name: "Staff only" })).toBeVisible();

  // A token that is not accepted.
  await page.getByLabel("Staff token").fill("not-a-real-token");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByTestId("admin-message")).toContainText("That token was not accepted");

  // The demo customer.
  await page.getByLabel("Staff token").fill(CUSTOMER_TOKEN);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByTestId("admin-page")).toHaveAttribute("data-access", "not-staff");
  await expect(page.getByTestId("admin-message")).toContainText("this page is for staff only");
  for (const testId of [
    "policy-studio",
    "settings-panel",
    "partners-panel",
    "review-queue-panel",
    "installation-panel",
    "admin-developer-panels",
  ]) {
    await expect(page.getByTestId(testId), testId).toHaveCount(0);
  }
});

test("the chat page's developer view links to /admin instead of drawing the staff panels", async ({
  page,
}) => {
  await page.goto("/chat");
  await expect(page.getByTestId("open-staff-page")).toHaveAttribute("href", "/admin");
  for (const testId of [
    "policy-studio",
    "settings-panel",
    "partners-panel",
    "review-queue-panel",
    "installation-panel",
  ]) {
    await expect(page.getByTestId(testId), testId).toHaveCount(0);
  }
  // Telemetry and the developer tools any signed-in person may use stay in the chat.
  await expect(page.getByTestId("observability-pane")).toBeVisible();
  await expect(page.getByTestId("scenario-player-button")).toBeVisible();
});

test("a customer cannot take a reviewer-only action from the page; a reviewer can", async ({
  page,
}) => {
  await page.goto("/chat");

  // The customer makes a real approval request and a real challenge, through the page.
  const approvalTurn = page.waitForResponse(
    (response) => response.url().endsWith("/api/chat") && response.request().method() === "POST",
  );
  await sendTurn(page, "run a projection simulation");
  const { approvalId } = (await (await approvalTurn).json()) as { approvalId: string };
  expect(approvalId).toBeTruthy();

  await sendTurn(page, "what is my balance?");
  const challengeCreated = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/challenges") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Request human review" }).last().click();
  const { challengeId } = (await (await challengeCreated).json()) as { challengeId: string };
  expect(challengeId).toBeTruthy();
  const ids = { approvalId, challengeId };

  // The customer: each reviewer-only action is refused with 403 and the rule's own words.
  for (const action of REVIEWER_ACTIONS) {
    const call = REVIEWER_ACTION_CALLS[action]!(ids);
    const result = await callFromPage(page, { ...call, token: CUSTOMER_TOKEN });
    expect(result, `${action} as the customer`).toEqual({
      status: 403,
      body: { error: ACTION_ROLES[action as keyof typeof ACTION_ROLES].refusal },
    });
  }
  // The Settings panel and the partner and key list reuse the Policy Studio's
  // `policy.view`, so neither is a row above. Straight to the API and through the web app's own pass-throughs, each
  // refuses with the refusal and nothing else.
  for (const url of [
    "/api/dev/policy",
    "/api/dev/settings",
    `${apiUrl}/v1/dev/settings`,
    "/api/dev/partners",
    `${apiUrl}/v1/dev/partners`,
    // The reviewer queue (doc 23, item 5) reuses `approval.decide`; its refusal is the same.
    "/api/dev/review-queue",
    `${apiUrl}/v1/dev/review-queue`,
  ]) {
    expect(await callFromPage(page, { url, token: CUSTOMER_TOKEN }), url).toEqual({
      status: 403,
      body: { error: "reviewer role required" },
    });
  }

  // Nothing changed: the approval still waits and the challenge is still open.
  const approvalBefore = await callFromPage(page, {
    url: `/api/approvals/${approvalId}`,
    token: CUSTOMER_TOKEN,
  });
  expect(approvalBefore.status).toBe(200);
  expect(approvalBefore.body).toMatchObject({ status: "pending" });
  expect(await challengeStatus(page, challengeId)).toBe("open");

  // The reviewer, from the same page: each action goes through.
  for (const action of REVIEWER_ACTIONS) {
    const call = REVIEWER_ACTION_CALLS[action]!(ids);
    const result = await callFromPage(page, { ...call, token: REVIEWER_TOKEN });
    expect(result.status, `${action} as the reviewer: ${JSON.stringify(result.body)}`).toBe(200);
  }
  for (const url of [
    "/api/dev/policy",
    "/api/dev/settings",
    `${apiUrl}/v1/dev/settings`,
    "/api/dev/partners",
    `${apiUrl}/v1/dev/partners`,
  ]) {
    expect((await callFromPage(page, { url, token: REVIEWER_TOKEN })).status, url).toBe(200);
  }

  // And the customer sees the reviewer's decisions on their own records.
  const approvalAfter = await callFromPage(page, {
    url: `/api/approvals/${approvalId}`,
    token: CUSTOMER_TOKEN,
  });
  expect(approvalAfter.body).toMatchObject({ status: "rejected" });
  expect(await challengeStatus(page, challengeId)).toBe("in_review");
});

/** The status of one challenge, as the customer who made it reads it. */
async function challengeStatus(page: Page, challengeId: string): Promise<string | undefined> {
  const list = await callFromPage(page, { url: "/api/challenges", token: CUSTOMER_TOKEN });
  expect(list.status).toBe(200);
  const items = (list.body as { items: Array<{ challengeId: string; status: string }> }).items;
  return items.find((item) => item.challengeId === challengeId)?.status;
}
