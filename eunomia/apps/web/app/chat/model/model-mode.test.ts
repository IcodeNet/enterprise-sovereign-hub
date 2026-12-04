import assert from "node:assert/strict";
import test from "node:test";
import { buildHistory, fallbackNotice, modelChoiceLabel, modelFactLines } from "./model-mode";
import type { ChatMessage } from "./types";

test("pill label is Offline model or the chosen online model", () => {
  assert.equal(modelChoiceLabel({ mode: "offline" }), "Offline model");
  assert.equal(
    modelChoiceLabel({ mode: "online", model: "azure:prod", label: "prod (Azure)" }),
    "Live · prod (Azure)",
  );
});

test("history keeps only the last six non-empty turns", () => {
  const messages: ChatMessage[] = Array.from({ length: 9 }, (_, index) => ({
    id: `m${index}`,
    role: index % 2 === 0 ? "user" : "assistant",
    content: `turn ${index}`,
  }));
  const history = buildHistory(messages);

  assert.equal(history.length, 6);
  assert.equal(history[0]?.content, "turn 3");
  assert.equal(history[5]?.role, "user");
});

test("fallback notice appears only when an online request was served offline", () => {
  assert.equal(
    fallbackNotice({ requested: "online", used: "online", model: "gpt-4o", fallbackReason: null }),
    null,
  );
  assert.equal(
    fallbackNotice({ requested: "offline", used: "offline", model: null, fallbackReason: null }),
    null,
  );
  assert.match(
    fallbackNotice({
      requested: "online",
      used: "offline",
      model: null,
      fallbackReason: "no_api_key",
    }) ?? "",
    /no API key/,
  );
  assert.equal(fallbackNotice(undefined), null);
});

test("the notice names a tripped breaker and an exhausted quota in plain words", () => {
  assert.equal(
    fallbackNotice({
      requested: "online",
      used: "offline",
      model: null,
      fallbackReason: "breaker_open",
    }),
    "Answered with the offline model because the online model kept failing, so it is paused for a short while.",
  );
  assert.equal(
    fallbackNotice({
      requested: "online",
      used: "offline",
      model: null,
      fallbackReason: "model_quota_exhausted",
    }),
    "Answered with the offline model because the online model's quota is used up.",
  );
});

test("a turn the spend guard served offline says why, in plain words", () => {
  assert.equal(
    fallbackNotice({
      requested: "online",
      used: "offline",
      model: null,
      fallbackReason: "daily_allowance_used",
    }),
    "Answered with the offline model because today's allowance of paid-model answers for this access code is used up.",
  );
});

test("a model's hover card: cost, latency, capability, where it runs and its limits; nothing guessed", () => {
  const lines = modelFactLines({
    id: "gpt-6-luna",
    label: "gpt-6-luna",
    provider: "openai",
    facts: {
      priceUsd: { input: 0.1, output: 0.5 },
      contextTokens: 1_050_000,
      reasoning: true,
      runsWhere: { kind: "openai", label: "OpenAI's cloud" },
      positioning: "Our most efficient model for focused, high-volume tasks.",
      costTier: "£",
      typicalTurnGbp: 0.0003,
      checkedOn: "2026-11-06",
    },
    measured: null,
  });
  assert.deepEqual(
    lines.map((line) => line.label),
    ["Cost", "Latency", "Capability", "Runs", "Boundaries"],
  );
  assert.match(
    lines[0]!.value,
    /^£: about £0\.0003 a typical turn \(\$0\.1 in \/ \$0\.5 out per million tokens, list price 2026-11-06\)$/,
  );
  // Latency is only what this installation measured.
  assert.equal(lines[1]!.value, "Not measured yet on this installation");
  assert.match(lines[2]!.value, /Reasoning model.*1,050,000 tokens/);
});
