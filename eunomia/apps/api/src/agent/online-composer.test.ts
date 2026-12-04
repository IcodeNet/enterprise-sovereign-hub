import test from "node:test";
import { eunomiaTools } from "@eunomia/tools";
import assert from "node:assert/strict";
import {
  availableOnlineModels,
  buildRequest,
  buildSystemPrompt,
  createOpenAIComposer,
  providerOf,
} from "./online-composer.js";
import { classifierLadder } from "./intent-classifier.js";
import type { AgentRunResult } from "./eunomia-agent.js";

const result: AgentRunResult = {
  intent: "balance",
  reply: "offline",
  toolCalled: "getAccountDetails",
  classifier: "rule",
  toolResult: { title: "Account summary", rows: [{ label: "Northfield", value: "£10.00" }] },
  hints: [],
};

test("system prompt lists the tool catalogue and this turn's evidence", () => {
  const prompt = buildSystemPrompt(result);

  assert.match(prompt, /getFscsCoverage/);
  assert.match(prompt, /Tool run this turn: getAccountDetails/);
  assert.match(prompt, /Northfield: £10\.00/);
});

test("a council's model is told only about the FAQ tool, a savings model about all of them", () => {
  const council = buildSystemPrompt(result, { EUNOMIA_INSTALLATION: "brookfield" });
  assert.match(council, /- searchFaq:/);
  assert.doesNotMatch(council, /- (getAccountDetails|getFscsCoverage|compareProducts):/);
  const savings = buildSystemPrompt(result, { EUNOMIA_INSTALLATION: "eunomia" });
  assert.match(savings, /Tools available to Eunomia \(run by the policy layer/);
  for (const name of Object.keys(eunomiaTools)) {
    assert.match(savings, new RegExp(`- ${name}:`), name);
  }
});

test("no models are offered until a provider has credentials", () => {
  assert.deepEqual(availableOnlineModels({}), []);
  assert.deepEqual(availableOnlineModels({ AZURE_OPENAI_ENDPOINT: "https://x" }), []);
});

test("OpenAI models come from EUNOMIA_ONLINE_MODELS, Azure deployments are prefixed", () => {
  const models = availableOnlineModels({
    OPENAI_API_KEY: "k",
    EUNOMIA_ONLINE_MODELS: "a, b",
    AZURE_OPENAI_ENDPOINT: "https://res.openai.azure.com",
    AZURE_OPENAI_API_KEY: "az",
    AZURE_OPENAI_DEPLOYMENTS: "prod-gpt4o",
  });

  assert.deepEqual(
    models.map((m) => m.id),
    ["a", "b", "azure:prod-gpt4o"],
  );
  assert.equal(models[2]?.provider, "azure");
  assert.ok(availableOnlineModels({ OPENAI_API_KEY: "k" }).length > 0);
});

test("Azure requests go to the deployment URL with an api-key header and no model field", async () => {
  const calls: Array<{
    url: string;
    headers: Record<string, string>;
    body: Record<string, unknown>;
  }> = [];
  const composer = createOpenAIComposer(
    {
      AZURE_OPENAI_ENDPOINT: "https://res.openai.azure.com/",
      AZURE_OPENAI_API_KEY: "az-key",
      AZURE_OPENAI_DEPLOYMENTS: "prod-gpt4o",
      AZURE_OPENAI_API_VERSION: "2024-10-21",
    },
    (async (url, init) => {
      calls.push({
        url: String(url),
        headers: init?.headers as Record<string, string>,
        body: JSON.parse(String(init?.body)),
      });
      return new Response(JSON.stringify({ choices: [{ message: { content: "azure says hi" } }] }));
    }) as typeof fetch,
  );

  const reply = await composer({ model: "azure:prod-gpt4o", message: "q", history: [], result });

  assert.equal(reply, "azure says hi");
  assert.equal(
    calls[0]?.url,
    "https://res.openai.azure.com/openai/deployments/prod-gpt4o/chat/completions?api-version=2024-10-21",
  );
  assert.equal(calls[0]?.headers["api-key"], "az-key");
  assert.equal(calls[0]?.headers.Authorization, undefined);
  assert.equal("model" in (calls[0]?.body ?? {}), false);
});

test("composer sends system prompt, history and message, and returns the reply text", async () => {
  const sent: { messages: Array<{ role: string; content: string }>; model: string }[] = [];
  const composer = createOpenAIComposer({ OPENAI_API_KEY: "k" }, (async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ choices: [{ message: { content: " Hi there " } }] }));
  }) as typeof fetch);

  const reply = await composer({
    model: "gpt-4o",
    message: "balance?",
    history: [{ role: "assistant", content: "earlier" }],
    result,
  });

  assert.equal(reply, "Hi there");
  assert.equal(sent[0]?.model, "gpt-4o");
  assert.deepEqual(
    sent[0]?.messages.map((m) => m.role),
    ["system", "assistant", "user"],
  );
});

test("composer rejects on HTTP errors and missing key", async () => {
  const failing = createOpenAIComposer(
    { OPENAI_API_KEY: "k" },
    (async () => new Response("no", { status: 500 })) as typeof fetch,
  );
  await assert.rejects(() => failing({ model: "m", message: "x", history: [], result }));
  await assert.rejects(() =>
    createOpenAIComposer({})({ model: "m", message: "x", history: [], result }),
  );
});

test("a 429 reports the provider's code, explanation and retry hint", async () => {
  const composer = createOpenAIComposer(
    { OPENAI_API_KEY: "k" } as NodeJS.ProcessEnv,
    (async () =>
      new Response(
        JSON.stringify({
          error: { code: "insufficient_quota", message: "You exceeded your current quota." },
        }),
        { status: 429, headers: { "retry-after": "20" } },
      )) as typeof fetch,
  );
  await assert.rejects(
    composer({ model: "gpt-4o-mini", message: "hi", history: [], result }),
    (error: Error) =>
      error.message ===
      "online model returned HTTP 429 (insufficient_quota): You exceeded your current quota. [retry after 20s]",
  );
});

test("a 400 keeps its message out of telemetry because it may echo the prompt", async () => {
  const composer = createOpenAIComposer(
    { OPENAI_API_KEY: "k" } as NodeJS.ProcessEnv,
    (async () =>
      new Response(JSON.stringify({ error: { code: "bad_request", message: "echoed prompt" } }), {
        status: 400,
      })) as typeof fetch,
  );
  await assert.rejects(
    composer({ model: "gpt-4o-mini", message: "hi", history: [], result }),
    (error: Error) => error.message === "online model returned HTTP 400 (bad_request)",
  );
});

test("local Ollama models are offered when the endpoint is set, and need no key", () => {
  const env = { EUNOMIA_OLLAMA_BASE_URL: "http://localhost:11434/v1/" };
  const local = availableOnlineModels(env);
  assert.deepEqual(
    local.map(({ id, label, provider }) => ({ id, label, provider })),
    [
      { id: "ollama:qwen3.5", label: "qwen3.5 (local)", provider: "ollama" },
      { id: "ollama:mistral", label: "mistral (local)", provider: "ollama" },
      { id: "ollama:gemma4:12b", label: "gemma4:12b (local)", provider: "ollama" },
    ],
  );
  // Free and on this machine: the picker's hover card says so.
  assert.deepEqual([local[0]?.facts?.costTier, local[0]?.facts?.runsWhere.kind], ["free", "local"]);
  const request = buildRequest("ollama:gemma4:12b", env);
  assert.equal(request.url, "http://localhost:11434/v1/chat/completions");
  assert.equal(request.bodyModel, "gemma4:12b");
  assert.equal(request.headers.Authorization, undefined);
  assert.deepEqual(request.bodyExtras, { reasoning_effort: "none" });
  assert.equal(request.timeoutMs, 18_000);
  assert.equal(providerOf("ollama:mistral"), "ollama");
  assert.equal(providerOf("azure:mini"), "azure");
  assert.equal(providerOf("gpt-4o-mini"), "openai");
});

test("local models stay off the classifier ladder unless it lists them", () => {
  const env = { EUNOMIA_OLLAMA_BASE_URL: "http://localhost:11434/v1", OPENAI_API_KEY: "k" };
  assert.ok(classifierLadder(env).every((option) => option.provider !== "ollama"));
  assert.deepEqual(
    classifierLadder({ ...env, EUNOMIA_CLASSIFIER_LADDER: "ollama:qwen3.5" }).map((o) => o.id),
    ["ollama:qwen3.5"],
  );
});
