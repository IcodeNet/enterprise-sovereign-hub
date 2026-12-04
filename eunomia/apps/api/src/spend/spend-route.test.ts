import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import { checkSpend, type ChatTurnDeps, type TurnBase } from "../routes/chat-turn.js";
import { FileJsonRecordStore } from "../shared/file-json-record-store.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import {
  LedgerSpendGuard,
  principalIdForToken,
  DEFAULT_MODEL_PRICES,
  type LedgerRecord,
} from "./spend-guard.js";

interface ChatBody {
  reply: string;
  modelMode?: { requested: string; used: string; fallbackReason: string | null };
}

/**
 * The real turn pipeline with a guard: a code allowed 2 paid turns a day and
 * a ceiling of £0.20, and a test composer that reports 1M input tokens per
 * call (£0.12 on gpt-4o-mini).
 */
async function withGuardedApp(
  fn: (send: (body: Record<string, unknown>) => Promise<ChatBody>) => Promise<void>,
): Promise<{ notices: number; composed: string[] }> {
  let notices = 0;
  const composed: string[] = [];
  await withTempDir("eunomia-spend-route-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      onlineComposer: async ({ model, onUsage }) => {
        composed.push(model);
        onUsage?.({ tokensIn: 1_000_000, tokensOut: 0 });
        return "A live answer.";
      },
      spendGuard: new LedgerSpendGuard({
        invites: {
          get: async (id) =>
            id === principalIdForToken("demo-customer-001")
              ? { label: "Sam", dailyPaidTurns: 2 }
              : null,
        },
        ledger: new FileJsonRecordStore<LedgerRecord>(join(dir, "spend-ledger.json")),
        monthlyCeilingGbp: 0.2,
        prices: DEFAULT_MODEL_PRICES,
        notifier: { ceilingReached: () => (notices += 1) },
      }),
    });
    try {
      await fn(async (payload) => {
        const token = (payload.token as string | undefined) ?? "demo-customer-001";
        const response = await app.inject({
          method: "POST",
          url: "/v1/chat",
          headers: { authorization: `Bearer ${token}` },
          payload: { message: "What is my balance?", mode: "online", ...payload, token: undefined },
        });
        assert.equal(response.statusCode, 200);
        return response.json() as ChatBody;
      });
    } finally {
      await app.close();
    }
  });
  return { notices, composed };
}

test("paid turns stop at the monthly ceiling: offline reply, plain reason, owner told once", async () => {
  const { notices, composed } = await withGuardedApp(async (send) => {
    const first = await send({ model: "gpt-4o-mini" });
    assert.equal(first.modelMode?.used, "online");
    const second = await send({ model: "gpt-4o-mini" }); // £0.24 spent: over £0.20
    assert.equal(second.modelMode?.used, "online");
    const third = await send({ model: "gpt-4o-mini" });
    assert.equal(third.modelMode?.used, "offline");
    assert.equal(third.modelMode?.fallbackReason, "monthly_ceiling_reached");
    assert.match(third.reply, /£/); // still a real answer, from the offline model
  });
  assert.deepEqual(composed, ["gpt-4o-mini", "gpt-4o-mini"]);
  assert.equal(notices, 1);
});

test("an uninvited code gets offline answers and no paid model is called", async () => {
  const { composed } = await withGuardedApp(async (send) => {
    const uninvited = await send({ model: "gpt-4o-mini", token: "demo-customer-002" });
    assert.equal(uninvited.modelMode?.fallbackReason, "not_invited");
  });
  assert.deepEqual(composed, []);
});

/** A turn context at the check-spend step, for an invited code. */
const stepContext = (requestedModel: string | undefined, mode: "online" | "offline") =>
  ({
    turn: { traceId: "t", customerId: "c", startedAt: 0, principalId: "code:x" },
    channel: { receivedMessage: "", approvalKeyPrefix: "chat", liveModels: "per-request" },
    message: "hi",
    mode,
    requestedModel,
    history: [],
  }) as TurnBase;

test("check-spend: a turn that asks for a local model reserves nothing", async () => {
  const reserved: string[] = [];
  const deps = {
    configuredModels: () => ["gpt-4o-mini", "ollama:qwen3.5"],
    spendGuard: {
      reserve: async (id: string) => {
        reserved.push(id);
        return { paidAllowed: true, reason: null };
      },
      record: async () => undefined,
      isPriced: () => true,
    },
  } as unknown as ChatTurnDeps;

  const local = await checkSpend.run(stepContext("ollama:qwen3.5", "online"), deps);
  const offline = await checkSpend.run(stepContext(undefined, "offline"), deps);
  const paid = await checkSpend.run(stepContext("gpt-4o-mini", "online"), deps);
  assert.deepEqual(reserved, ["code:x"]);
  assert.equal(local.kind === "continue" && local.ctx.spend.paidAllowed, false);
  assert.equal(offline.kind === "continue" && offline.ctx.spend.paidAllowed, false);
  assert.equal(paid.kind === "continue" && paid.ctx.spend.paidAllowed, true);
});
