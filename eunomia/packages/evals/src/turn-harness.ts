/**
 * One harness for every eval suite (roadmap 5): cases run through the real
 * app (buildApp) and its whole turn pipeline (input screen, spend, classify,
 * policy, consent, approval, tool, compose, verify, serve), never through
 * the agent alone, so an eval scores what a customer would actually get.
 *
 * Sign-in needs a token map and the server an origin allowlist, both read
 * when the server module loads; the harness supplies its own (the demo
 * tokens the eval cases use) when none is configured, so suites run the
 * same anywhere and never rely on test mode.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { buildApp as BuildApp } from "@eunomia/api/server.js";

export type AppOptions = Parameters<typeof BuildApp>[0];
export type App = ReturnType<typeof BuildApp>;

const EVAL_TOKENS = {
  "demo-customer-001": { customerId: "customer-001", role: "customer" },
  "demo-customer-002": { customerId: "customer-002", role: "customer" },
  "demo-customer-003": { customerId: "customer-003", role: "customer" },
  "demo-customer-004": { customerId: "customer-004", role: "customer" },
  "demo-customer-005": { customerId: "customer-005", role: "customer" },
  "demo-customer-006": { customerId: "customer-006", role: "customer" },
};

let buildApp: typeof BuildApp | null = null;

async function loadApp(): Promise<typeof BuildApp> {
  if (buildApp) return buildApp;
  if (!process.env.EUNOMIA_AUTH_TOKENS_JSON && !process.env.EUNOMIA_DEMO_TOKENS) {
    process.env.EUNOMIA_AUTH_TOKENS_JSON = JSON.stringify(EVAL_TOKENS);
  }
  // The server refuses to start without a browser-origin allowlist; suites make no browser calls.
  process.env.EUNOMIA_ALLOWED_ORIGINS ??= "http://localhost:3000";
  buildApp = (await import("@eunomia/api/server.js")).buildApp;
  return buildApp;
}

/** A fresh app on its own temporary stores, closed and cleaned up after `run`. */
export async function withApp<T>(options: AppOptions, run: (app: App) => Promise<T>): Promise<T> {
  const build = await loadApp();
  const dir = await mkdtemp(join(tmpdir(), "eunomia-eval-"));
  const app = build({
    approvalStorePath: join(dir, "approvals.json"),
    challengeStorePath: join(dir, "challenges.json"),
    traceStorePath: join(dir, "traces.json"),
    policyAuditPath: join(dir, "policy-audit.jsonl"),
    reviewOutboxPath: join(dir, "review-outbox.json"),
    feedbackStorePath: join(dir, "feedback.json"),
    spendLedgerPath: join(dir, "spend-ledger.json"),
    conversationStorePath: join(dir, "conversations.json"),
    // Complaints in a run are handed to a person: into the run's own folder, never the package's.
    handoffStorePath: join(dir, "handoffs.json"),
    // Logs to standard error: a suite's JSON report owns standard output (the gate parses it).
    logger: { level: "warn", stream: process.stderr },
    ...options,
  });
  try {
    return await run(app);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/** One chat turn as a signed-in customer; the parsed JSON response. */
export async function chatTurn<T = Record<string, unknown>>(
  app: App,
  token: string,
  payload: Record<string, unknown>,
): Promise<{ status: number; body: T }> {
  const response = await app.inject({
    method: "POST",
    url: "/v1/chat",
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
  return { status: response.statusCode, body: response.json() as T };
}
