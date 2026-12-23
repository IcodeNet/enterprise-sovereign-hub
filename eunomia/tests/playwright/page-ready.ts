import { expect, type Page } from "@playwright/test";

/**
 * How long the page may take to become live: 15 s, not the usual 5 s. A
 * `next dev` server sends large, unshrunk development scripts that the
 * browser must download and run before React takes over, and on a busy
 * machine the first page of a run has taken more than 5 s to do that. This
 * measures the test machine, not the app: every check after it keeps the
 * usual 5 s.
 */
const PAGE_LIVE_TIMEOUT_MS = 15_000;

/**
 * How long to wait for the reply to one chat turn: 20 s, not the usual 5 s
 * (issue #171). The API answers a demo turn in a few milliseconds, but every
 * turn passes through the `next dev` web server first, and on a busy machine
 * that server sometimes stalls before it passes a request on. In one measured
 * stall the browser waited 7.2 s for a turn the API answered in 13 ms, while
 * the shared machine had about 7 jobs waiting for its 2 processors; the worst
 * stall seen was about 16 s. 20 s is that worst stall plus a margin of about
 * 4 s, so a stall as bad as any seen so far still passes. Like
 * PAGE_LIVE_TIMEOUT_MS, this measures the test machine, not the app.
 */
export const TURN_REPLY_TIMEOUT_MS = 20_000;

/**
 * Waits until the chat page is live: React has taken over the page the server
 * sent ("hydration"), so typing and clicks reach the page's own code (issue
 * #166).
 *
 * Why this is needed: `page.goto` returns once the browser's "load" event
 * fires, but React can finish hydrating a little after that, more so on a
 * busy machine or a freshly started dev server. Until then the page looks
 * finished (the server already drew the heading, the message box and the
 * empty panels), yet nothing behind it runs:
 * - text typed into the message box is not seen by React, so the Send button
 *   stays disabled and the click waits until the test runs out of time;
 * - a token typed into "Bearer token" is never applied, so the page keeps the
 *   default customer;
 * - a panel opened then (for example the Observability pane or the
 *   Installation panel) closes again or never reads its data, because React
 *   did not see it open.
 * A test that acted at once failed now and then, and passed on its retry.
 *
 * The signal: the Observability pane's connection status says "Connected"
 * (`data-status="connected"`). The page connects to the live event stream from
 * its own code, which only runs after hydration, so this cannot show early.
 * It needs the developer view (the pane is a developer tool) and a valid
 * token, which every page starts with (the demo customer).
 */
export async function waitForLivePage(page: Page): Promise<void> {
  await expect(page.getByTestId("observability-connection-status")).toHaveAttribute(
    "data-status",
    "connected",
    { timeout: PAGE_LIVE_TIMEOUT_MS },
  );
}

/**
 * Opens the staff page, `/admin` (E09, doc 23, section 3, item 9), and, when
 * a token is given, gives it in the page's "Staff token" field (the test
 * servers run with sign-in off). Waits for the live page first, as
 * waitForLivePage does for the chat: the page sets `data-ready` from its own
 * code, which runs only once React has taken over. The first visit of a run
 * compiles the page in `next dev`, so it gets PAGE_LIVE_TIMEOUT_MS too.
 */
export async function openStaffPage(page: Page, token?: string): Promise<void> {
  await page.goto("/admin");
  await expect(page.getByTestId("admin-page")).toHaveAttribute("data-ready", "true", {
    timeout: PAGE_LIVE_TIMEOUT_MS,
  });
  if (token === undefined) return;
  await page.getByLabel("Staff token").fill(token);
  await page.getByRole("button", { name: "Continue" }).click();
}
