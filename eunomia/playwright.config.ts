import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import {
  DEMO_AUTH_TOKENS_JSON,
  DEFAULT_DEMO_BEARER_TOKEN,
} from "./apps/api/src/auth/demo-tokens.js";
import { LOCAL_LANGFUSE, isSwitchOff } from "./scripts/dev-env.mjs";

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
const e2eDataDir = mkdtempSync(join(tmpdir(), "eunomia-e2e-"));
const e2eStores = {
  EUNOMIA_APPROVAL_STORE_PATH: join(e2eDataDir, "approvals.json"),
  EUNOMIA_CHALLENGE_STORE_PATH: join(e2eDataDir, "challenges.json"),
  EUNOMIA_TRACE_STORE_PATH: join(e2eDataDir, "traces.json"),
  EUNOMIA_POLICY_AUDIT_PATH: join(e2eDataDir, "policy-audit.jsonl"),
  // Stores added 2026-11-04: kept with the e2e data, never the dev server's files.
  EUNOMIA_CONVERSATION_STORE_PATH: join(e2eDataDir, "conversations.json"),
  EUNOMIA_FEEDBACK_STORE_PATH: join(e2eDataDir, "feedback.json"),
  EUNOMIA_REVIEW_OUTBOX_PATH: join(e2eDataDir, "review-outbox.json"),
  EUNOMIA_WRITE_STORE_PATH: join(e2eDataDir, "writes.json"),
  // Labels and experiments (roadmap 15a): never into the repo's clients folder from a test run.
  EUNOMIA_CLIENT_FILES_DIR: join(e2eDataDir, "clients"),
};

const webPort = readPort("EUNOMIA_E2E_WEB_PORT", 3000);
const apiPort = readPort("EUNOMIA_E2E_API_PORT", 8787);
const webUrl = `http://127.0.0.1:${webPort}`;
const apiUrl = `http://127.0.0.1:${apiPort}`;

export default defineConfig({
  testDir: "./tests/playwright",
  fullyParallel: true,
  retries: 1,
  // Runs after both web servers answer: compiles every /api route of the
  // dev server once, so no test pays that cost inside its own time limit (#130).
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
        NEXT_PUBLIC_EUNOMIA_API_URL: apiUrl,
        NEXT_PUBLIC_EUNOMIA_APPROVAL_POLL_MS: "2000",
        NEXT_PUBLIC_EUNOMIA_BEARER_TOKEN: DEFAULT_DEMO_BEARER_TOKEN,
        NEXT_PUBLIC_EUNOMIA_DEMO_PROFILE_TOKENS:
          "demo-customer-001,demo-customer-002,demo-customer-003,demo-customer-004,demo-customer-005,demo-customer-006",
        EUNOMIA_NEXT_DIST_DIR: ".next-playwright-qa",
      },
    },
  ],
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});

function readPort(envName: string, fallback: number): number {
  const raw = process.env[envName];
  if (raw === undefined) {
    return fallback;
  }

  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`${envName} must be an integer between 1 and 65535.`);
  }

  return port;
}
