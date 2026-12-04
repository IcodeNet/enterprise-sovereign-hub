import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_MODEL_PRICES } from "../spend/spend-guard.js";
import {
  costTier,
  DEFAULT_OPENAI_MODELS,
  factsFor,
  MODEL_CATALOGUE,
  typicalTurnGbp,
} from "./model-catalogue.js";
import { availableOnlineModels, buildRequest } from "./online-composer.js";

test("every offered hosted model is priced, so the spend ceiling can count it", () => {
  for (const id of DEFAULT_OPENAI_MODELS) {
    assert.ok(MODEL_CATALOGUE[id]?.priceUsd, id);
    assert.ok(DEFAULT_MODEL_PRICES[id], id);
  }
  // The spend guard reads the catalogue: gpt-6-luna $0.10 / $0.50 at 0.8 GBP per USD.
  assert.deepEqual(DEFAULT_MODEL_PRICES["gpt-6-luna"], {
    inputPerMillion: 0.08,
    outputPerMillion: 0.4,
  });
});

const tier = (id: string) => costTier(typicalTurnGbp(factsFor(id), id.startsWith("ollama:")));

test("cost marks come from one typical turn: free locally, £ to £££ hosted, ? when unknown", () => {
  assert.deepEqual(
    [
      "ollama:qwen3.5",
      "gpt-6-luna",
      "gpt-6.1-terra",
      "gpt-6.1-sol",
      "gpt-6-astra",
      "azure:prod",
    ].map(tier),
    ["free", "£", "££", "££", "£££", "?"],
  );
});

test("a model past its retirement date is not offered; GPT-4o is no longer a default", () => {
  const env = { OPENAI_API_KEY: "k", EUNOMIA_ONLINE_MODELS: "gpt-4o-mini,gpt-6-luna" };
  assert.deepEqual(
    availableOnlineModels(env, "2027-01-14").map((m) => m.id),
    ["gpt-4o-mini", "gpt-6-luna"],
  );
  assert.deepEqual(
    availableOnlineModels(env, "2027-01-15").map((m) => m.id),
    ["gpt-6-luna"],
  );
  assert.deepEqual(
    availableOnlineModels({ OPENAI_API_KEY: "k" }).map((m) => m.id),
    DEFAULT_OPENAI_MODELS,
  );
});

test("a reasoning model is sent no temperature and a low reasoning effort", () => {
  const env = { OPENAI_API_KEY: "k" };
  assert.deepEqual(buildRequest("gpt-6-luna", env).bodyExtras, { reasoning_effort: "low" });
  assert.equal(buildRequest("gpt-6-luna", env).reasoning, true);
  assert.equal(buildRequest("gpt-4o-mini", env).reasoning, undefined);
});
