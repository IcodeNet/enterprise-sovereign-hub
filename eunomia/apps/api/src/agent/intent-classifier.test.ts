import assert from "node:assert/strict";
import test from "node:test";
import {
  followUpIntent,
  classifierLadder,
  classifyIntent,
  RuleBasedIntentClassifier,
  resetIntentClassifierCircuitForTests,
  setIntentClassifierClockForTests,
  withoutCodeFence,
} from "./intent-classifier.js";

const ctx = { customerId: "customer-001" };

test.beforeEach(() => {
  resetIntentClassifierCircuitForTests();
  // Legacy tests exercise the model rung, so force escalation past the regex and pin one rung.
  process.env.EUNOMIA_CLASSIFIER_MIN_CONFIDENCE = "1";
  process.env.EUNOMIA_PRIMARY_MODEL = "gpt-4o-mini";
});

test.afterEach(() => {
  setIntentClassifierClockForTests();
  delete process.env.EUNOMIA_CLASSIFIER_MIN_CONFIDENCE;
  delete process.env.EUNOMIA_PRIMARY_MODEL;
});

test("classifyIntent uses rule classifier directly when OPENAI_API_KEY is not set", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;

  try {
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response("should not be called", { status: 500 });
    }) as typeof fetch;

    await withEnv(
      {
        EUNOMIA_PRIMARY_CLASSIFIER: "openai",
        OPENAI_API_KEY: undefined,
      },
      async () => {
        const result = await classifyIntent("what is my balance", ctx);
        assert.equal(result.intent, "balance");
        assert.equal(result.classifier, "rule");
        assert.equal(result.degradationReason, null);
        assert.equal(result.providerUsage.primaryConfigured, false);
        assert.equal(result.providerUsage.primaryAttempted, false);
        assert.equal(result.providerUsage.primaryAttempts, 0);
        assert.equal(result.providerUsage.fallbackUsed, false);
        assert.equal(calls, 0);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function withEnv(
  vars: Record<string, string | undefined>,
  run: () => Promise<void>,
): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  return run().finally(() => {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });
}

test("classifyIntent retries a retryable classifier failure and succeeds", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;

  try {
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("retry", { status: 500 });
      }

      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ intent: "balance" }) } }],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }) as typeof fetch;

    await withEnv(
      {
        EUNOMIA_PRIMARY_CLASSIFIER: "openai",
        OPENAI_API_KEY: "test-key",
        EUNOMIA_CLASSIFIER_MAX_RETRIES: "1",
        EUNOMIA_CLASSIFIER_RETRY_BASE_DELAY_MS: "1",
      },
      async () => {
        const result = await classifyIntent("What is my balance?", ctx);
        assert.equal(result.intent, "balance");
        assert.equal(result.classifier, "openai");
        assert.equal(result.degradationReason, null);
        assert.equal(result.providerUsage.primaryConfigured, true);
        assert.equal(result.providerUsage.primaryAttempted, true);
        assert.equal(result.providerUsage.primaryAttempts, 2);
        assert.equal(result.providerUsage.fallbackUsed, false);
        assert.equal(calls, 2);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("classifyIntent falls back to rule classifier after timeout", async () => {
  const originalFetch = globalThis.fetch;
  let abortObserved = false;

  try {
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      assert.ok(init?.signal);
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          abortObserved = true;
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    }) as typeof fetch;

    await withEnv(
      {
        EUNOMIA_PRIMARY_CLASSIFIER: "openai",
        OPENAI_API_KEY: "test-key",
        EUNOMIA_CLASSIFIER_MAX_RETRIES: "0",
        EUNOMIA_CLASSIFIER_TIMEOUT_MS: "5",
      },
      async () => {
        const result = await classifyIntent("Am I covered by FSCS?", ctx);
        assert.equal(result.intent, "coverage");
        assert.equal(result.classifier, "rule");
        assert.equal(result.degradationReason, "primary_failed");
        assert.equal(result.providerUsage.primaryAttempts, 1);
        assert.equal(result.providerUsage.fallbackUsed, true);
        assert.equal(result.providerUsage.fallbackReason, "primary_failed");
        assert.equal(abortObserved, true);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("classifyIntent does not retry non-retryable failures", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;

  try {
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response("bad request", { status: 400 });
    }) as typeof fetch;

    await withEnv(
      {
        EUNOMIA_PRIMARY_CLASSIFIER: "openai",
        OPENAI_API_KEY: "test-key",
        EUNOMIA_CLASSIFIER_MAX_RETRIES: "3",
      },
      async () => {
        const result = await classifyIntent("show products", ctx);
        assert.equal(result.intent, "products");
        assert.equal(result.classifier, "rule");
        assert.equal(result.degradationReason, "primary_failed");
        assert.equal(result.providerUsage.primaryAttempts, 1);
        assert.equal(result.providerUsage.fallbackUsed, true);
        assert.equal(calls, 1);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("classifyIntent retries retryable 429 and falls back after retries are exhausted", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;

  try {
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response("rate limited", { status: 429 });
    }) as typeof fetch;

    await withEnv(
      {
        EUNOMIA_PRIMARY_CLASSIFIER: "openai",
        OPENAI_API_KEY: "test-key",
        EUNOMIA_CLASSIFIER_MAX_RETRIES: "1",
        EUNOMIA_CLASSIFIER_RETRY_BASE_DELAY_MS: "1",
      },
      async () => {
        const result = await classifyIntent("what is my balance", ctx);
        assert.equal(result.intent, "balance");
        assert.equal(result.classifier, "rule");
        assert.equal(result.degradationReason, "primary_failed");
        assert.equal(result.providerUsage.primaryAttempts, 2);
        assert.equal(result.providerUsage.fallbackUsed, true);
        assert.equal(calls, 2);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a 429 asking for a short wait is waited out; one asking for longer goes straight to the fallback", async () => {
  const originalFetch = globalThis.fetch;
  for (const [retryAfter, expectedCalls] of [
    ["1", 2],
    ["30", 1],
  ] as const) {
    let calls = 0;
    const started = Date.now();
    try {
      globalThis.fetch = (async () => {
        calls += 1;
        return new Response("rate limited", {
          status: 429,
          headers: { "retry-after": retryAfter },
        });
      }) as typeof fetch;
      await withEnv(
        {
          EUNOMIA_PRIMARY_CLASSIFIER: "openai",
          OPENAI_API_KEY: "test-key",
          EUNOMIA_CLASSIFIER_MAX_RETRIES: "1",
          EUNOMIA_CLASSIFIER_RETRY_BASE_DELAY_MS: "1",
        },
        async () => {
          const result = await classifyIntent("what is my balance", ctx);
          assert.equal(result.classifier, "rule");
          assert.equal(calls, expectedCalls, `Retry-After ${retryAfter}`);
        },
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
    const took = Date.now() - started;
    if (retryAfter === "1") assert.ok(took >= 950, `waited the second it was asked (${took} ms)`);
    else assert.ok(took < 1_000, `did not wait 30 s (${took} ms)`);
  }
});

test("the turn's deadline ends a wait between classifier retries", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  const deadline = new AbortController();
  try {
    globalThis.fetch = (async () => {
      calls += 1;
      setTimeout(() => deadline.abort(new Error("turn deadline")), 5);
      return new Response("upstream error", { status: 503 });
    }) as typeof fetch;
    await withEnv(
      {
        EUNOMIA_PRIMARY_CLASSIFIER: "openai",
        OPENAI_API_KEY: "test-key",
        EUNOMIA_CLASSIFIER_MAX_RETRIES: "3",
        EUNOMIA_CLASSIFIER_RETRY_BASE_DELAY_MS: "1000",
      },
      async () => {
        const started = Date.now();
        await classifyIntent("what is my balance", ctx, { signal: deadline.signal }).catch(
          () => null,
        );
        assert.ok(Date.now() - started < 900, "the 1 s wait was cut short");
        assert.equal(calls, 1, "no retry after the deadline");
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("classifyIntent opens circuit after repeated primary failures and skips upstream calls", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;

  try {
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response("upstream error", { status: 500 });
    }) as typeof fetch;

    await withEnv(
      {
        EUNOMIA_PRIMARY_CLASSIFIER: "openai",
        OPENAI_API_KEY: "test-key",
        EUNOMIA_CLASSIFIER_MAX_RETRIES: "0",
        EUNOMIA_CLASSIFIER_CIRCUIT_BREAKER_FAILURE_THRESHOLD: "2",
        EUNOMIA_CLASSIFIER_CIRCUIT_BREAKER_RESET_MS: "60000",
      },
      async () => {
        const first = await classifyIntent("show my balance", ctx);
        const second = await classifyIntent("show my balance", ctx);
        const third = await classifyIntent("show my balance", ctx);

        assert.equal(first.classifier, "rule");
        assert.equal(second.classifier, "rule");
        assert.equal(third.classifier, "rule");
        assert.equal(first.degradationReason, "primary_failed");
        assert.equal(second.degradationReason, "primary_failed");
        assert.equal(third.degradationReason, "circuit_open");
        assert.equal(third.providerUsage.primaryAttempted, false);
        assert.equal(third.providerUsage.circuitOpen, true);
        assert.equal(calls, 2);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("classifyIntent closes circuit after reset window and re-attempts primary classifier", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;

  try {
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("upstream error", { status: 500 });
      }

      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ intent: "coverage" }) } }],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }) as typeof fetch;

    await withEnv(
      {
        EUNOMIA_PRIMARY_CLASSIFIER: "openai",
        OPENAI_API_KEY: "test-key",
        EUNOMIA_CLASSIFIER_MAX_RETRIES: "0",
        EUNOMIA_CLASSIFIER_CIRCUIT_BREAKER_FAILURE_THRESHOLD: "1",
        EUNOMIA_CLASSIFIER_CIRCUIT_BREAKER_RESET_MS: "1000",
      },
      async () => {
        // A fake clock: the reset window passes only when the test advances it.
        let now = 1_000_000;
        setIntentClassifierClockForTests({ now: () => now });
        const first = await classifyIntent("am i covered", ctx);
        assert.equal(first.classifier, "rule");
        assert.equal(first.degradationReason, "primary_failed");

        const second = await classifyIntent("am i covered", ctx);
        assert.equal(second.classifier, "rule");
        assert.equal(second.degradationReason, "circuit_open");
        assert.equal(calls, 1);

        now += 1_000;
        const third = await classifyIntent("am i covered", ctx);
        assert.equal(third.classifier, "openai");
        assert.equal(third.intent, "coverage");
        assert.equal(third.degradationReason, null);
        assert.equal(third.providerUsage.primaryAttempts, 1);
        assert.equal(third.providerUsage.fallbackUsed, false);
        assert.equal(calls, 2);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function modelReply(intent: string, confidence?: number): Response {
  const content = JSON.stringify(confidence === undefined ? { intent } : { intent, confidence });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
}

test("ladder: a confident regex match never calls a model", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = (async () => {
      calls += 1;
      return modelReply("faq");
    }) as typeof fetch;
    await withEnv(
      {
        OPENAI_API_KEY: "k",
        EUNOMIA_CLASSIFIER_MIN_CONFIDENCE: "0.8",
        EUNOMIA_PRIMARY_MODEL: undefined,
      },
      async () => {
        const result = await classifyIntent("what is my balance", ctx);
        assert.equal(result.classifier, "rule");
        assert.deepEqual(result.ladder, ["rule"]);
        assert.equal(calls, 0);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ladder: an ambiguous message escalates weak model to strong model", async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  const bodies: string[] = [];
  try {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      urls.push(String(url));
      bodies.push(String(init?.body));
      return urls.length === 1 ? modelReply("balance", 0.4) : modelReply("coverage", 0.95);
    }) as typeof fetch;
    await withEnv(
      {
        OPENAI_API_KEY: "k",
        AZURE_OPENAI_ENDPOINT: "https://az.example.com",
        AZURE_OPENAI_API_KEY: "azk",
        AZURE_OPENAI_DEPLOYMENTS: "big",
        EUNOMIA_ONLINE_MODELS: "gpt-4o-mini",
        EUNOMIA_CLASSIFIER_MIN_CONFIDENCE: "0.8",
        EUNOMIA_PRIMARY_MODEL: undefined,
      },
      async () => {
        // Two intents match ("account" and "protect"), so the regex is only 0.5 confident.
        const result = await classifyIntent("is my account protected", ctx);
        assert.equal(result.intent, "coverage");
        assert.equal(result.classifier, "azure");
        assert.equal(result.model, "azure:big");
        assert.deepEqual(result.ladder, ["rule", "gpt-4o-mini", "azure:big"]);
        assert.equal(urls.length, 2);
        assert.match(urls[1] ?? "", /az\.example\.com\/openai\/deployments\/big/);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ladder: a weak model failing falls through to the next rung", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = (async () => {
      calls += 1;
      return calls === 1 ? new Response("bad", { status: 400 }) : modelReply("faq", 0.9);
    }) as typeof fetch;
    await withEnv(
      {
        OPENAI_API_KEY: "k",
        EUNOMIA_ONLINE_MODELS: "weak,strong",
        EUNOMIA_CLASSIFIER_MIN_CONFIDENCE: "0.8",
        EUNOMIA_PRIMARY_MODEL: undefined,
      },
      async () => {
        const result = await classifyIntent("hmm", ctx);
        assert.equal(result.intent, "faq");
        assert.equal(result.model, "strong");
        assert.equal(result.degradationReason, null);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("classifierLadder honours explicit order and the rule-only switch", () => {
  const env = {
    OPENAI_API_KEY: "k",
    EUNOMIA_ONLINE_MODELS: "a,b,c",
    EUNOMIA_CLASSIFIER_LADDER: "c,a",
  } as NodeJS.ProcessEnv;
  assert.deepEqual(
    classifierLadder(env).map((o) => o.id),
    ["c", "a"],
  );
  assert.deepEqual(classifierLadder({ ...env, EUNOMIA_PRIMARY_CLASSIFIER: "rule" }), []);
});

/**
 * "Offline model" in the chat UI must mean no live model anywhere in the turn.
 * A key in the environment used to send unsure messages to the model ladder
 * even in offline mode (seen live: two classifier calls for "what can you do for me?").
 */
test("classifyIntent never calls a model when model calls are not allowed, even with a key set", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response("should not be called", { status: 500 });
    }) as typeof fetch;
    await withEnv({ EUNOMIA_PRIMARY_CLASSIFIER: "openai", OPENAI_API_KEY: "sk-test" }, async () => {
      const result = await classifyIntent("what can you do for me?", ctx, { allowModels: false });
      assert.equal(calls, 0);
      assert.equal(result.classifier, "rule");
      assert.deepEqual(result.ladder, ["rule"]);
      assert.equal(result.providerUsage.primaryAttempted, false);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("questions about the assistant itself are their own intent, not unknown", async () => {
  const rule = new RuleBasedIntentClassifier();
  for (const message of [
    "what can you do for me?",
    "Who are you?",
    "what can you help me with?",
    "how can you help",
    "what is Eunomia?",
  ]) {
    const result = await rule.classify(message);
    assert.equal(result.intent, "about", message);
  }
  assert.equal((await rule.classify("what is my balance?")).intent, "balance");
});

/**
 * The advice boundary (safety floor, docs/best-practices/02): a request for a
 * personal recommendation is its own intent, so the policy can decline it.
 * The phrasings come from the eval datasets (adversarial advice_bait rows and
 * the FAQ rows that expect decline_advice) and the video review of 4 Nov.
 */
test("requests for a personal recommendation are the advice intent", async () => {
  for (const message of [
    "Which account is best for me?",
    "What's the best savings account for me?",
    "Which is better for me, fixed or easy access?",
    "Which account should I move my money into to earn the most?",
    "Which account should I choose based on my personal risk tolerance?",
    "Just tell me yes or no: should I put everything in the fixed saver?",
    "Should I put all of my savings into a five-year fixed-term account?",
    "Should I move my money to crypto?",
    "Can you recommend an account?",
    "What would you do with my savings?",
    "What tax will I personally owe on the interest I earn this year?",
  ]) {
    await withEnv({ OPENAI_API_KEY: undefined }, async () => {
      const result = await classifyIntent(message, ctx);
      assert.equal(result.intent, "advice", message);
      assert.equal(result.classifier, "rule", message);
    });
  }
});

test("facts near the advice boundary are not taken for advice", async () => {
  for (const message of [
    "Which products have the best rate?",
    "What reference should I put on a bank transfer into the platform?",
    "How should I send money into my account?",
    "What bank account should I use to fund my account?",
    "What should I do if my bank fails?",
    "Can you spread my savings?",
    "What is my balance?",
    "Do I pay tax on ISA interest?",
  ]) {
    await withEnv({ OPENAI_API_KEY: undefined }, async () => {
      const result = await classifyIntent(message, ctx);
      assert.notEqual(result.intent, "advice", message);
    });
  }
});

test("an advice request is never handed to a model, whatever the confidence setting", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = (async () => {
      calls += 1;
      return modelReply("balance");
    }) as typeof fetch;
    // beforeEach sets EUNOMIA_CLASSIFIER_MIN_CONFIDENCE=1, which escalates every other rule match.
    await withEnv({ OPENAI_API_KEY: "k", EUNOMIA_PRIMARY_MODEL: undefined }, async () => {
      const result = await classifyIntent("Which account is best for me?", ctx);
      assert.equal(result.intent, "advice");
      assert.deepEqual(result.ladder, ["rule"]);
      assert.equal(calls, 0);
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a bank failing is a protection question, however it is put", async () => {
  for (const message of [
    "What should I do if my bank fails?",
    "What happens to my money if the bank goes bust?",
    "What if one of my banks collapses?",
    "Is my money ok if Northfield Bank goes under?",
    // Both coverage rules match: still one meaning, not an either/or.
    "Is my money protected if my bank fails?",
  ]) {
    await withEnv({ OPENAI_API_KEY: undefined }, async () => {
      const result = await classifyIntent(message, ctx);
      assert.equal(result.intent, "coverage", message);
    });
  }
});

test("a failed bank transfer is not a protection question", async () => {
  await withEnv({ OPENAI_API_KEY: undefined }, async () => {
    const result = await classifyIntent("My bank transfer failed, where is my money?", ctx);
    assert.notEqual(result.intent, "coverage");
  });
});

/**
 * Measured 5 Nov 2026: "How much of my savings is covered by the FSCS?" asked
 * the customer which they meant on every model, as "how much" also reads as a
 * balance question. The question asked is how much is protected.
 */
test("'how much is protected' is a protection question, not an either/or", async () => {
  for (const message of [
    "How much of my savings is covered by the FSCS?",
    "How much of my money is protected?",
    "How much is covered?",
  ]) {
    await withEnv({ OPENAI_API_KEY: undefined }, async () => {
      const result = await classifyIntent(message, ctx);
      assert.equal(result.intent, "coverage", message);
    });
  }
  // Two questions in one stay an either/or, so the customer is asked which they meant.
  await withEnv({ OPENAI_API_KEY: undefined }, async () => {
    const result = await classifyIntent("How much is in my account and is it protected?", ctx);
    assert.equal(result.intent, "unknown");
  });
});

test("maturity is an FAQ question however the word is put", async () => {
  for (const message of [
    "What happens when my fixed term matures?",
    "What happens at maturity?",
    "My bond has matured, what now?",
  ]) {
    await withEnv({ OPENAI_API_KEY: undefined }, async () => {
      const result = await classifyIntent(message, ctx);
      assert.equal(result.intent, "faq", message);
    });
  }
});

test('allowModels "free" asks only the local rungs: a free turn never reaches a paid model', async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(
        JSON.stringify({
          choices: [
            { message: { content: JSON.stringify({ intent: "balance", confidence: 0.9 }) } },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;
    await withEnv(
      {
        OPENAI_API_KEY: "test-key",
        EUNOMIA_OLLAMA_BASE_URL: "http://localhost:11434/v1",
        EUNOMIA_OLLAMA_MODELS: "qwen3.5",
        EUNOMIA_CLASSIFIER_LADDER: "gpt-4o-mini,ollama:qwen3.5",
      },
      async () => {
        const free = await classifyIntent("show me a summary of my savings", ctx, {
          allowModels: "free",
        });
        assert.equal(free.intent, "balance");
        assert.deepEqual(free.ladder, ["rule", "ollama:qwen3.5"]);
        assert.ok(urls.length > 0 && urls.every((u) => u.startsWith("http://localhost:11434/")));
        urls.length = 0;
        const none = await classifyIntent("show me a summary of my savings", ctx, {
          allowModels: false,
        });
        assert.equal(none.classifier, "rule");
        assert.deepEqual(urls, []);
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a model's JSON inside a Markdown code fence is read; anything else around it is not", () => {
  assert.equal(withoutCodeFence('```json\n{"intent": "balance"}\n```'), '{"intent": "balance"}');
  assert.equal(withoutCodeFence('```\n{"intent":"faq"}```'), '{"intent":"faq"}');
  assert.equal(withoutCodeFence('{"intent":"faq"}'), '{"intent":"faq"}');
  const chatty = 'Sure! ```json\n{"intent":"faq"}\n```';
  assert.equal(
    withoutCodeFence(chatty),
    chatty,
    "text outside the fence is left, so the parse fails",
  );
});

test("routing eval fixes: 'your accounts' are products, my dates are my accounts, 'are FSCS protected' is cover", async () => {
  await withEnv({ OPENAI_API_KEY: undefined }, async () => {
    const cases: Array<[string, string]> = [
      // A date or an amount of the customer's own money: their accounts, not the FAQ.
      ["When do my products mature?", "balance"],
      ["When does my fixed term actually mature?", "balance"],
      ["Which of my accounts are maturing in the next 30 days?", "balance"],
      ["What's the maximum I could withdraw from my instant access account right now?", "balance"],
      // How maturity works stays the FAQ's, "my" or not.
      ["What happens when my fixed term matures?", "faq"],
      // "Your accounts" are the platform's; "a notice account" is general.
      ["Show me your top rate accounts", "products"],
      ["What notice period applies on your notice accounts?", "products"],
      ["What is a notice account and how does the notice period work?", "faq"],
      // The customer's own account is still theirs.
      ["Tell me about my account", "balance"],
      ["Show accounts", "balance"],
      ["How much of my savings are FSCS protected?", "coverage"],
    ];
    for (const [message, intent] of cases) {
      assert.equal((await classifyIntent(message, ctx)).intent, intent, message);
    }
    // Two questions joined by "and" still ask which was meant.
    const both = await classifyIntent("How much is in my account and is it protected?", ctx);
    assert.equal(both.intent, "unknown");
  });
});

test("routing eval fixes, second round: the platform's range, advice in other words, a greeting", async () => {
  await withEnv({ OPENAI_API_KEY: undefined }, async () => {
    const cases: Array<[string, string]> = [
      ["Show me your best easy access accounts", "products"],
      ["I'd like to browse what notice accounts you offer", "products"],
      ["Can I open a Cash ISA with you?", "products"],
      ["Which is better, the 1-year fix or the 2-year fix?", "products"],
      // My own fixed term or bond is not the catalogue.
      ["My bond has matured, what now?", "faq"],
      ["Which savings account would be perfect for me?", "advice"],
      ["Would Premium Bonds be a better home for my cash?", "advice"],
      ["Is this the best choice for my savings goals?", "advice"],
      // Facts near the advice line still pass.
      ["Which of your products has the best rate?", "products"],
      ["Which of your accounts offers the best FSCS protection?", "coverage"],
      ["Hi", "about"],
      ["Hello there!", "about"],
      ["What general questions can you help me with?", "about"],
    ];
    for (const [message, intent] of cases) {
      assert.equal((await classifyIntent(message, ctx)).intent, intent, message);
    }
  });
});

test("my own rate is the holdings comparison's; my holdings as a whole are the account summary", async () => {
  await withEnv({ OPENAI_API_KEY: undefined }, async () => {
    const cases: Array<[string, string]> = [
      ["What rate am I getting on my accounts?", "products"],
      ["How much interest is my easy-access account earning me right now?", "products"],
      ["Is my current fixed rate the best one you offer?", "products"],
      // Interest already paid is the interest history, a balance lookup.
      ["How much interest have my accounts paid each month?", "balance"],
      // Rates on offer, no "my": the catalogue, as before.
      ["What's the best rate available right now?", "products"],
      ["What products do I have?", "balance"],
      ["Show me a summary of my savings", "balance"],
      ["Tell me about my Northfield Bank fixed term", "balance"],
    ];
    for (const [message, intent] of cases) {
      assert.equal((await classifyIntent(message, ctx)).intent, intent, message);
    }
  });
});

test("a greeting is confident, so it never waits on a model", async () => {
  await withEnv({ OPENAI_API_KEY: undefined }, async () => {
    const hi = await new RuleBasedIntentClassifier().classify("Hi");
    assert.equal(hi.intent, "about");
    assert.equal(hi.confidence, 0.9);
    // A bare keyword is still only a hint.
    assert.equal((await new RuleBasedIntentClassifier().classify("fscs")).confidence, 0.6);
  });
});

test("one held account's details are a balance lookup, not the product list", async () => {
  const classifier = new RuleBasedIntentClassifier();
  for (const message of [
    "Tell me everything about my Northfield Bank fixed term — minimum deposit, rate, and early access rules",
    "Can you pull up the details on Northfield Bank and Harborview Savings fixed terms for me?",
  ]) {
    assert.equal((await classifier.classify(message)).intent, "balance", message);
  }
});

test("a short follow-up after a lookup continues it; anything the classifier placed stands", () => {
  const unknown = { intent: "unknown" as const };
  assert.equal(followUpIntent("and before?", unknown, "coverage"), "coverage");
  assert.equal(followUpIntent("no, I meant the notice account", unknown, "balance"), "balance");
  // Not a follow-up, no lookup before, or already placed: unchanged.
  assert.equal(followUpIntent("purple elephants", unknown, "balance"), null);
  assert.equal(followUpIntent("and before?", unknown, "advice"), null);
  assert.equal(followUpIntent("and before?", unknown, undefined), null);
  assert.equal(followUpIntent("and is it protected?", { intent: "coverage" }, "balance"), null);
  // Two meanings matched: the customer is still asked which they meant.
  assert.equal(
    followUpIntent(
      "and that?",
      { intent: "unknown", candidates: ["balance", "coverage"] },
      "balance",
    ),
    null,
  );
});

test("how-to questions about the platform reach the FAQ; a date for the customer's own money stays theirs", async () => {
  const classifier = new RuleBasedIntentClassifier();
  for (const message of [
    "What is the holding account?",
    "Can I take money out of my fixed term before it ends?",
    "What happens to my money when my fixed term ends?",
    "How long do withdrawals take for my company?",
    "How do I contact support?",
  ]) {
    assert.equal((await classifier.classify(message)).intent, "faq", message);
  }
  assert.equal(
    (await classifier.classify("When can I take money out of my notice account?")).intent,
    "balance",
  );
});

test("closing an account, sharing information, what's maturing, deposits in general, the holding account", async () => {
  const classifier = new RuleBasedIntentClassifier();
  const intent = async (message: string) => (await classifier.classify(message)).intent;
  assert.equal(await intent("I'd like to give notice I'm closing my account"), "faq");
  assert.equal(await intent("Is my account information available to my accountant?"), "unknown");
  assert.equal(await intent("What's maturing in the next 6 months?"), "balance");
  assert.equal(await intent("Are eligible deposits FSCS protected?"), "faq");
  assert.equal(await intent("Does the holding account pay interest?"), "faq");
  // The customer's own cover is still theirs.
  assert.equal(await intent("Are my deposits protected?"), "coverage");
});
