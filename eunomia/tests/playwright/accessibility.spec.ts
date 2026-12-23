/**
 * The automatic accessibility check (E09, issue #10; doc 23,
 * docs/industrialisation/23-e09-admin-portal-inventory.md, section 3, item 2).
 *
 * axe (the free, open-source accessibility checker, through its Playwright
 * package @axe-core/playwright) reads each page as the browser drew it and
 * reports faults against WCAG 2.1 level AA (the Web Content Accessibility
 * Guidelines, the usual standard; the tags below pick its level A and AA
 * rules, from version 2.0 and 2.1). For example: a button or field with no
 * name a screen reader can say, or text with too little colour contrast.
 *
 * It checks four views of the chat page, the only page the web app has (the
 * home page "/" sends you to "/chat"):
 *  - the signed-out view, as a person sees it when web sign-in is on and they
 *    have not signed in (the "Sign in" link and the "Please sign in." notice).
 *    The sign-in screen itself belongs to the identity provider, not to this
 *    app; the test servers run with sign-in off, so the page's two sign-in
 *    answers are given by the test (see showSignedOutView);
 *  - the page as the demo customer, after one turn, in the developer view;
 *  - the same page in the "Customer view" (what a customer sees, with the
 *    developer tools hidden);
 *  - the page as the demo reviewer, with the staff panels open: the
 *    Observability pane, the Installation panel, the Policy Studio, the
 *    Settings panel and the partner and key list (its empty state: the test
 *    API has no database).
 *
 * One name is checked directly as well: the message box must be called
 * "Message" (see expectMessageBoxNamed).
 *
 * Every fault fails the test unless KNOWN_ISSUES lists it, by view, rule and
 * element, with the reason it is not fixed yet. An entry that no longer
 * matches a fault fails too, so the list only shrinks when a fault is fixed.
 * No rule is switched off. Nothing here calls a model: the API under test
 * runs offline.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { waitForLivePage } from "./page-ready.js";

/** WCAG 2.0 and 2.1, levels A and AA: the target in doc 23, item 2. */
const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const REVIEWER_TOKEN = "demo-reviewer-001";

/** The views checked below, as written in KNOWN_ISSUES. */
type View = "signed-out" | "customer" | "customer-view" | "reviewer-staff-panels";

/**
 * Faults that are known and not fixed yet, each with its reason. `target` is
 * axe's CSS selector for the element, as printed by a failing run. Such a
 * selector can carry a generated class name (for example
 * `.page_primaryButton__bL8yp`), which changes when the styles change: the
 * entry then fails as no longer matching, and needs the new selector.
 * Keep this list in step with doc 23, section 3, item 2.
 */
const KNOWN_ISSUES: Array<{ view: View; rule: string; target: string; reason: string }> = [];

/** One fault on one element: what axe found, where, and what it says to fix. */
type Finding = { view: View; rule: string; target: string; summary: string };

/**
 * Waits until every one-off animation on the page has finished, so axe reads
 * the colours the page ends with. A new line in the activity list fades in
 * over 220 ms (`message-arrive` in page.module.css). If axe reads it halfway,
 * the text is still pale and fails the colour-contrast rule although the
 * finished line passes. This happened on the signed-out view, whose lines
 * can arrive just before the check. Animations that repeat for ever (the
 * "working" pulse) are left out, because they never finish.
 */
async function waitForAnimationsToFinish(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== "running" ||
          animation.effect?.getComputedTiming().iterations === Infinity,
      ),
  );
}

async function findFaults(page: Page, view: View): Promise<Finding[]> {
  await waitForAnimationsToFinish(page);
  const results = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  return results.violations.flatMap((violation) =>
    violation.nodes.map((node) => ({
      view,
      rule: violation.id,
      target: node.target.join(" "),
      summary: `${violation.help} (${violation.impact ?? "no impact given"}): ${node.failureSummary ?? ""}`,
    })),
  );
}

/**
 * Fails on any fault not in KNOWN_ISSUES, and on any KNOWN_ISSUES entry for
 * this view that no longer matches a fault (it was fixed: remove the entry).
 */
async function expectNoNewFaults(page: Page, view: View): Promise<void> {
  const found = await findFaults(page, view);
  const isKnown = (finding: Finding) =>
    KNOWN_ISSUES.some(
      (known) =>
        known.view === finding.view &&
        known.rule === finding.rule &&
        known.target === finding.target,
    );
  const unknown = found.filter((finding) => !isKnown(finding));
  expect(unknown, `accessibility faults in the ${view} view`).toEqual([]);

  const stale = KNOWN_ISSUES.filter(
    (known) =>
      known.view === view &&
      !found.some((finding) => finding.rule === known.rule && finding.target === known.target),
  );
  expect(stale, `KNOWN_ISSUES entries for the ${view} view that no longer match a fault`).toEqual(
    [],
  );
}

/**
 * The message box must be named "Message" by its own label (aria-label in
 * EunomiaThread.tsx). axe alone does not catch a missing label here: with no
 * label, the browser falls back to the placeholder ("Ask Eunomia something")
 * as the name, and axe accepts that. We do not rely on the placeholder: it is
 * an example of what to type, it disappears once the person starts typing,
 * and it changes with each installation's assistant name. So the name is
 * checked directly, in both customer views.
 */
async function expectMessageBoxNamed(page: Page): Promise<void> {
  await expect(page.getByPlaceholder("Ask Eunomia something")).toHaveAccessibleName("Message");
}

/**
 * Waits until the page has drawn its header and message box. The server
 * draws both, so this alone does not mean the page responds yet: the
 * customer and reviewer tests also wait for waitForLivePage (page-ready.ts)
 * before they type or open a panel. The signed-out test waits for the
 * "signed-out" notice instead, which only the page's own code can show.
 */
async function waitForChat(page: Page): Promise<void> {
  await expect(page.getByPlaceholder("Ask Eunomia something")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

async function sendTurnAndWait(page: Page, message: string): Promise<void> {
  await page.getByPlaceholder("Ask Eunomia something").fill(message);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("button", { name: "Request human review" }).last()).toBeVisible();
}

/** Signs in through the page's own profile and token picker (developer tools). */
async function signInAs(page: Page, token: string): Promise<void> {
  const input = page.getByLabel("Bearer token");
  if (!(await input.isVisible())) {
    await page.getByTestId("demo-access-control").locator("summary").click();
  }
  await input.fill(token);
  await input.blur();
  // Close the picker again: while open it covers the panels below it.
  await page.getByTestId("demo-access-control").locator(":scope > summary").click();
  await expect(input).toBeHidden();
}

async function openDisclosure(page: Page, testId: string): Promise<void> {
  const disclosure = page.getByTestId(testId);
  if ((await disclosure.getAttribute("open")) === null) {
    await disclosure.locator(":scope > summary").click();
  }
  await expect(disclosure).toHaveAttribute("open", "");
}

/**
 * Shows the page as it is with web sign-in on and nobody signed in. The test
 * servers run with sign-in off, so the test gives the two answers the web
 * server would give: the session route says "sign-in on, not signed in", and
 * a turn is refused as "not signed in" (which shows the "Please sign in."
 * notice). Every other call goes to the real servers.
 */
async function showSignedOutView(page: Page): Promise<void> {
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({ json: { signInEnabled: true, signedIn: false } }),
  );
  await page.route("**/api/chat", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 401, json: { error: "not signed in" } })
      : route.continue(),
  );
  await page.goto("/chat");
  await waitForChat(page);
  await expect(page.getByTestId("signed-out")).toBeVisible();
  await page.getByPlaceholder("Ask Eunomia something").fill("what is my balance?");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByTestId("session-ended")).toContainText("Please sign in.");
}

test("the signed-out view has no new accessibility faults", async ({ page }) => {
  await showSignedOutView(page);
  await expectNoNewFaults(page, "signed-out");
});

test("the chat page as a customer, after one turn, has no new accessibility faults", async ({
  page,
}) => {
  await page.goto("/chat");
  await waitForChat(page);
  await waitForLivePage(page);
  await sendTurnAndWait(page, "what is my balance?");
  await expectNoNewFaults(page, "customer");
  await expectMessageBoxNamed(page);

  // What a customer sees in production: every developer tool hidden.
  await page.getByTestId("customer-preview-switch").click();
  await expect(page.getByTestId("customer-preview-banner")).toBeVisible();
  await expectNoNewFaults(page, "customer-view");
  await expectMessageBoxNamed(page);
});

test("the chat page as a reviewer, with the staff panels open, has no new accessibility faults", async ({
  page,
}) => {
  await page.goto("/chat");
  await waitForChat(page);
  // Issue #166: this test once waited over 5 s for "installation-folders" and
  // passed on retry. It used to type the token and open the panels as soon as
  // the server's page was drawn, before React had taken over the page. A
  // click or a token given then is lost: a panel opened then closes again or
  // never reads its data, which matches what was seen. The panel's own data
  // comes back well within 5 s, so the usual limit stays, and the test waits
  // for the live page instead.
  await waitForLivePage(page);
  await signInAs(page, REVIEWER_TOKEN);

  await openDisclosure(page, "observability-disclosure");
  await openDisclosure(page, "installation-panel");
  await expect(page.getByTestId("installation-folders")).toBeVisible();
  await openDisclosure(page, "policy-studio");
  await expect(page.getByTestId("policy-studio-rules")).toBeVisible();
  await openDisclosure(page, "settings-panel");
  await expect(page.getByTestId("settings-panel-values")).toBeVisible();
  await openDisclosure(page, "partners-panel");
  await expect(page.getByTestId("partners-panel-values")).toBeVisible();
  await expectNoNewFaults(page, "reviewer-staff-panels");
});
