import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import {
  DEMO_AUTH_TOKENS_JSON,
  DEFAULT_DEMO_BEARER_TOKEN,
} from "./apps/api/src/auth/demo-tokens.js";
import { LOCAL_LANGFUSE, isSwitchOff } from "./scripts/dev-env.mjs";
import {
  apiPort,
  apiUrl,
  devToolsOffApiPort,
  devToolsOffApiUrl,
  devToolsOffWebPort,
  devToolsOffWebUrl,
  webPort,
  webUrl,
} from "./tests/playwright/e2e-servers.js";

/**
 * Browser tests do not need Langfuse, and their turns would clutter your dev
 * traces, so the API under test sends nothing unless EUNOMIA_E2E_LANGFUSE is
 * on (`pnpm e2e:playwright:langfuse` starts the stack and sets it). Empty
 * values override any LANGFUSE_* already in your shell.
 */
const e2eLangfuse =
  process.env.EUNOMIA_E2E_LANGFUSE !== undefined && !isSwitchOff(process.env.EUNOMIA_E2E_LANGFUSE)
    ? LOCAL_LANGFUSE
    : { LANGFUSE_HOST: "", LANGFUSE_PUBLIC_KEY: "", LANGFUSE_SECRET_KEY: "" };

/**
 * The API under test keeps its approvals, traces and audit log in a fresh
 * folder for every run. It used to share ./data with the dev server, so test
 * turns piled into your local dev data, and an approval from an earlier run
 * could be returned to a later one.
 */
function e2eStoresIn(dataDir: string): Record<string, string> {
  return {
    EUNOMIA_APPROVAL_STORE_PATH: join(dataDir, "approvals.json"),
    EUNOMIA_CHALLENGE_STORE_PATH: join(dataDir, "challenges.json"),
    EUNOMIA_TRACE_STORE_PATH: join(dataDir, "traces.json"),
    EUNOMIA_POLICY_AUDIT_PATH: join(dataDir, "policy-audit.jsonl"),
    // Stores added 2026-11-04: kept with the e2e data, never the dev server's files.
    EUNOMIA_CONVERSATION_STORE_PATH: join(dataDir, "conversations.json"),
    EUNOMIA_FEEDBACK_STORE_PATH: join(dataDir, "feedback.json"),
    EUNOMIA_REVIEW_OUTBOX_PATH: join(dataDir, "review-outbox.json"),
    EUNOMIA_WRITE_STORE_PATH: join(dataDir, "writes.json"),
    // Labels and experiments (roadmap 15a): never into the repo's clients folder from a test run.
    EUNOMIA_CLIENT_FILES_DIR: join(dataDir, "clients"),
  };
}
const e2eStores = e2eStoresIn(mkdtempSync(join(tmpdir(), "eunomia-e2e-")));
/** The developer-tools-off API keeps its own folder, so two servers never write one file. */
const devToolsOffStores = e2eStoresIn(mkdtempSync(join(tmpdir(), "eunomia-e2e-dev-tools-off-")));

/** Settings both web servers share; each adds its own API address and switch. */
const e2eWebEnv = {
  NEXT_PUBLIC_EUNOMIA_APPROVAL_POLL_MS: "2000",
  NEXT_PUBLIC_EUNOMIA_BEARER_TOKEN: DEFAULT_DEMO_BEARER_TOKEN,
  NEXT_PUBLIC_EUNOMIA_DEMO_PROFILE_TOKENS:
    "demo-customer-001,demo-customer-002,demo-customer-003,demo-customer-004,demo-customer-005,demo-customer-006",
};

/** The folder of tests that run against the developer-tools-off pair (tests/playwright/e2e-servers.ts). */
const DEV_TOOLS_OFF_TESTS = /dev-tools-off[\\/]/;

export default defineConfig({
  testDir: "./tests/playwright",
  fullyParallel: true,
  retries: 1,
  // Runs after every web server below answers: compiles every /api route of
  // each web app the projects open (developer tools on, and off) once, so no
  // test pays that cost inside its own time limit (#130).
  globalSetup: "./tests/playwright/global-setup.ts",
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: webUrl,
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "pnpm --filter @eunomia/api start",
      url: `${apiUrl}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        PORT: String(apiPort),
        EUNOMIA_AUTH_TOKENS_JSON: DEMO_AUTH_TOKENS_JSON,
        EUNOMIA_ALLOWED_ORIGINS: webUrl,
        ...e2eStores,
        // Many tests share one customer within a minute; the limit itself is unit-tested.
        EUNOMIA_RATE_LIMIT_PER_MINUTE: "1000",
        ...e2eLangfuse,
      },
    },
    {
      command: `cd apps/web && pnpm dev -p ${webPort}`,
      url: `${webUrl}/chat`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...e2eWebEnv,
        NEXT_PUBLIC_EUNOMIA_API_URL: apiUrl,
        EUNOMIA_NEXT_DIST_DIR: ".next-playwright-qa",
      },
    },
    /**
     * The developer-tools-off pair (E09, doc 23 item 1): production's default.
     * Started after the usual pair; it adds about half a minute to a run from
     * a fresh dev server, most of it the web server's first compile of /chat.
     */
    {
      command: "pnpm --filter @eunomia/api start",
      url: `${devToolsOffApiUrl}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        PORT: String(devToolsOffApiPort),
        EUNOMIA_DEV_TOOLS: "off",
        EUNOMIA_AUTH_TOKENS_JSON: DEMO_AUTH_TOKENS_JSON,
        EUNOMIA_ALLOWED_ORIGINS: devToolsOffWebUrl,
        ...devToolsOffStores,
        EUNOMIA_RATE_LIMIT_PER_MINUTE: "1000",
        ...e2eLangfuse,
      },
    },
    {
      command: `cd apps/web && pnpm dev -p ${devToolsOffWebPort}`,
      url: `${devToolsOffWebUrl}/chat`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ...e2eWebEnv,
        NEXT_PUBLIC_EUNOMIA_API_URL: devToolsOffApiUrl,
        // Read when the web app is built (next dev builds as it serves): any value but "on" is off.
        NEXT_PUBLIC_EUNOMIA_DEV_TOOLS: "off",
        EUNOMIA_NEXT_DIST_DIR: ".next-playwright-qa-dev-tools-off",
      },
    },
  ],
  projects: [
    {
      name: "chromium",
      testIgnore: DEV_TOOLS_OFF_TESTS,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "chromium-dev-tools-off",
      testMatch: DEV_TOOLS_OFF_TESTS,
      use: { ...devices["Desktop Chrome"], baseURL: devToolsOffWebUrl },
    },
  ],
});
