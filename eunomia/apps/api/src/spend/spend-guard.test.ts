import assert from "node:assert/strict";
import test from "node:test";
import type { LlmCall } from "../agent/llm-call.js";
import type { JsonRecordStore } from "../shared/json-record-store.js";
import { pricesFromEnv } from "./spend-config.js";
import {
  callCostGbp,
  DEFAULT_MODEL_PRICES,
  LedgerSpendGuard,
  principalIdForToken,
  type Invite,
  type LedgerRecord,
} from "./spend-guard.js";

function memoryLedger(): JsonRecordStore<LedgerRecord> & { rows: LedgerRecord[] } {
  const store = {
    rows: [] as LedgerRecord[],
    list: async () => structuredClone(store.rows),
    save: async (records: LedgerRecord[]) => {
      store.rows = structuredClone(records);
    },
  };
  return store;
}

function guard(
  options: {
    invites?: Record<string, Invite>;
    ceiling?: number;
    now?: () => Date;
  } = {},
) {
  const notices: Array<{ month: string; spentGbp: number }> = [];
  const ledger = memoryLedger();
  const invites = options.invites ?? { "code:a": { label: "Sam", dailyPaidTurns: 3 } };
  const spendGuard = new LedgerSpendGuard({
    invites: { get: async (id) => invites[id] ?? null },
    ledger,
    monthlyCeilingGbp: options.ceiling ?? 3,
    prices: DEFAULT_MODEL_PRICES,
    notifier: { ceilingReached: (details) => notices.push(details) },
    now: options.now ?? (() => new Date("2026-11-03T12:00:00Z")),
  });
  return { spendGuard, notices, ledger };
}

const call = (overrides: Partial<LlmCall> = {}): LlmCall => ({
  purpose: "compose",
  provider: "openai",
  model: "gpt-4o-mini",
  status: "ok",
  durationMs: 100,
  attempts: 1,
  tokensIn: 1_000_000,
  tokensOut: 0,
  confidence: null,
  error: null,
  ...overrides,
});

test("a code gets its daily allowance of paid turns, then is refused", async () => {
  const { spendGuard } = guard();
  const results = [];
  for (let i = 0; i < 4; i += 1) results.push(await spendGuard.reserve("code:a"));
  assert.deepEqual(
    results.map((r) => r.reason),
    [null, null, null, "daily_allowance_used"],
  );
});

test("a burst of parallel turns cannot overshoot the allowance", async () => {
  const { spendGuard } = guard();
  const results = await Promise.all(Array.from({ length: 10 }, () => spendGuard.reserve("code:a")));
  assert.equal(results.filter((r) => r.paidAllowed).length, 3);
});

test("the allowance starts again the next day (UTC)", async () => {
  let now = new Date("2026-11-03T23:59:00Z");
  const { spendGuard } = guard({ now: () => now });
  for (let i = 0; i < 3; i += 1) await spendGuard.reserve("code:a");
  assert.equal((await spendGuard.reserve("code:a")).paidAllowed, false);
  now = new Date("2026-11-04T00:01:00Z");
  assert.equal((await spendGuard.reserve("code:a")).paidAllowed, true);
});

test("an unknown or revoked code never reaches a paid model", async () => {
  const { spendGuard } = guard({
    invites: { "code:gone": { label: "Old", dailyPaidTurns: 20, revoked: true } },
  });
  assert.equal((await spendGuard.reserve("code:nobody")).reason, "not_invited");
  assert.equal((await spendGuard.reserve("code:gone")).reason, "code_revoked");
});

test("crossing the monthly ceiling stops every code and tells the owner once", async () => {
  const { spendGuard, notices } = guard({ ceiling: 0.2 });
  assert.equal((await spendGuard.reserve("code:a")).paidAllowed, true);
  await spendGuard.record([call()]); // £0.12
  assert.equal(notices.length, 0);
  await spendGuard.record([call()]); // £0.24, over £0.20
  await spendGuard.record([call()]);
  assert.equal(notices.length, 1);
  assert.equal(notices[0]?.month, "2026-11");
  assert.equal((await spendGuard.reserve("code:a")).reason, "monthly_ceiling_reached");
});

test("costs: local models are free, an unpriced model cannot be counted", () => {
  assert.equal(callCostGbp(call({ model: "ollama:mistral" }), DEFAULT_MODEL_PRICES), 0);
  assert.equal(callCostGbp(call({ model: "azure:my-mini" }), DEFAULT_MODEL_PRICES), null);
  assert.equal(
    callCostGbp(call({ tokensIn: 1_000_000, tokensOut: 1_000_000 }), DEFAULT_MODEL_PRICES),
    0.6,
  );
  const { spendGuard } = guard();
  assert.equal(spendGuard.isPriced("ollama:qwen3.5"), true);
  assert.equal(spendGuard.isPriced("azure:my-mini"), false);
});

test("the ledger never holds the access code itself", async () => {
  const { spendGuard, ledger } = guard({
    invites: { [principalIdForToken("demo-customer-001")]: { label: "Sam", dailyPaidTurns: 3 } },
  });
  await spendGuard.reserve(principalIdForToken("demo-customer-001"));
  assert.doesNotMatch(JSON.stringify(ledger.rows), /demo-customer-001/);
  assert.match(principalIdForToken("demo-customer-001"), /^code:[0-9a-f]{16}$/);
});

test("configured prices replace the defaults; a malformed price stops start-up", () => {
  const prices = pricesFromEnv(
    '{"azure:my-mini":{"inputPerMillion":0.12,"outputPerMillion":0.48}}',
  );
  assert.deepEqual(prices["azure:my-mini"], { inputPerMillion: 0.12, outputPerMillion: 0.48 });
  assert.ok(prices["gpt-4o-mini"]);
  assert.throws(() => pricesFromEnv('{"x":{"inputPerMillion":"cheap"}}'), /needs inputPerMillion/);
});
