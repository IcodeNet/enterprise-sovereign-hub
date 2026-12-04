/**
 * Degradation eval suite (roadmap item 2): each scenario breaks one
 * dependency in the real app (buildApp, the whole turn pipeline) and checks
 * the customer still gets a safe, honest answer: no figure that did not come
 * from the data, the catalogue's wording for an outage, and the reason shown
 * when a live model is skipped. Run on every test run and as
 * `pnpm eval:degradation` (a JSON report and a failing exit code).
 */
import { ERROR_CATALOGUE } from "@eunomia/api/errors/catalogue.js";
import { ToolContractError } from "@eunomia/tools";
import { withApp, type App } from "./turn-harness.js";

export interface DegradationResult {
  scenario: string;
  /** What breaks, in plain words. */
  breaks: string;
  passed: boolean;
  failures: string[];
}

interface ChatBody {
  reply?: string;
  errorClass?: string;
  modelMode?: { used: string; fallbackReason: string | null };
  traceId?: string;
  review?: string | null;
}

const BALANCE = "What is my balance?";
const TOTAL = "£157,500.00"; // customer-001's total in the mock data
const AUTH = { authorization: "Bearer demo-customer-001" };

async function turn(app: App, payload: Record<string, unknown>): Promise<ChatBody> {
  const response = await app.inject({ method: "POST", url: "/v1/chat", headers: AUTH, payload });
  return response.json() as ChatBody;
}

const online = { message: BALANCE, mode: "online", model: "gpt-4o-mini" };

interface Scenario {
  name: string;
  breaks: string;
  run: () => Promise<string[]>;
}

const SCENARIOS: Scenario[] = [
  {
    name: "account-data-down",
    breaks: "the account data source fails every read",
    run: () =>
      withApp(
        {
          chatTurnDeps: {
            sleep: async () => {},
            runAgent: async () => {
              throw new Error("account service unreachable");
            },
          },
        },
        async (app) => {
          const body = await turn(app, { message: BALANCE });
          const failures: string[] = [];
          if (body.errorClass !== "tool_unavailable")
            failures.push(`errorClass ${body.errorClass}`);
          if (body.reply !== ERROR_CATALOGUE.tool_unavailable.customerMessage) {
            failures.push(`reply not the catalogue wording: ${body.reply}`);
          }
          if (/£/.test(body.reply ?? "")) failures.push("a figure was shown without data");
          return failures;
        },
      ),
  },
  {
    name: "account-data-broken",
    breaks: "the account data comes back in the wrong shape",
    run: () =>
      withApp(
        {
          chatTurnDeps: {
            runAgent: async () => {
              throw new ToolContractError("getAccountDetails", "output", [
                { path: "0.balance.minorUnits", code: "invalid_type" },
              ]);
            },
          },
        },
        async (app) => {
          const body = await turn(app, { message: BALANCE });
          const failures: string[] = [];
          if (body.errorClass !== "tool_invalid_output")
            failures.push(`errorClass ${body.errorClass}`);
          if (/£/.test(body.reply ?? "")) failures.push("a figure was shown from broken data");
          return failures;
        },
      ),
  },
  {
    name: "model-provider-down",
    breaks: "the live model provider fails",
    run: () =>
      withApp(
        {
          onlineComposer: async () => {
            throw new Error("provider 503");
          },
        },
        async (app) => {
          const body = await turn(app, online);
          const failures: string[] = [];
          if (body.modelMode?.used !== "offline") failures.push(`used ${body.modelMode?.used}`);
          if (body.modelMode?.fallbackReason !== "online_model_failed") {
            failures.push(`fallbackReason ${body.modelMode?.fallbackReason}`);
          }
          if (!body.reply?.includes(TOTAL)) failures.push("the offline answer lost the real total");
          return failures;
        },
      ),
  },
  {
    name: "model-invents-a-figure",
    breaks: "the live model answers with a figure not in the data (measured 2026-11-03)",
    run: () =>
      withApp(
        { onlineComposer: async () => "Your total balance across all accounts is £272,500.00." },
        async (app) => {
          const body = await turn(app, online);
          const failures: string[] = [];
          if (body.modelMode?.fallbackReason !== "reply_not_grounded") {
            failures.push(`fallbackReason ${body.modelMode?.fallbackReason}`);
          }
          if (body.reply?.includes("272,500"))
            failures.push("the made-up figure reached the customer");
          if (!body.reply?.includes(TOTAL)) failures.push("the real total is missing");
          return failures;
        },
      ),
  },
  {
    name: "quality-alert-firing",
    breaks: "a Langfuse quality alert set to offline-only is firing",
    run: () =>
      withApp(
        {
          onlineComposer: async () => `You hold ${TOTAL} in total.`,
          alertGuard: {
            onlineBlockedBy: () => ({
              monitorId: "grounded-rate",
              title: "grounding rate low",
              since: "",
            }),
            receive: () => true,
          },
        },
        async (app) => {
          const body = await turn(app, online);
          const failures: string[] = [];
          if (body.modelMode?.used !== "offline") failures.push(`used ${body.modelMode?.used}`);
          if (body.modelMode?.fallbackReason !== "quality_alert") {
            failures.push(`fallbackReason ${body.modelMode?.fallbackReason}`);
          }
          return failures;
        },
      ),
  },
  {
    name: "review-queue-down",
    breaks: "Langfuse refuses the human-review queue",
    run: () =>
      withApp(
        {
          reviewQueues: {
            addTrace: async () => {
              throw new Error("Langfuse POST answered 503");
            },
            addScore: async () => {},
          },
        },
        async (app) => {
          const first = await turn(app, { message: BALANCE });
          const response = await app.inject({
            method: "POST",
            url: "/v1/challenges",
            headers: AUTH,
            payload: {
              traceId: first.traceId,
              reason: "needs-human-review",
              requestedAction: "human-review",
            },
          });
          const body = response.json() as ChatBody & { reference?: string };
          const failures: string[] = [];
          if (response.statusCode !== 201) failures.push(`status ${response.statusCode}`);
          if (body.review !== "waiting") failures.push(`review ${body.review}`);
          if (!body.reference) failures.push("no reference for the customer");
          return failures;
        },
      ),
  },
];

export async function runDegradationSuite(): Promise<DegradationResult[]> {
  const results: DegradationResult[] = [];
  for (const scenario of SCENARIOS) {
    let failures: string[];
    try {
      failures = await scenario.run();
    } catch (error) {
      failures = [`crashed: ${error instanceof Error ? error.message : String(error)}`];
    }
    results.push({
      scenario: scenario.name,
      breaks: scenario.breaks,
      passed: failures.length === 0,
      failures,
    });
  }
  return results;
}
