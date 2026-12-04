/**
 * The router service (fix 5, owner 2026-11-26): one contract in the core, a
 * question in and an intent out, with each domain plugging in its own
 * adapter. The core keeps the mechanism (the rung ladder from free rules to
 * models, retries, the circuit breaker, follow-ups and the domain's
 * allowed intents, in intent-classifier.ts and chat-turn.ts); an adapter
 * brings the words: its rules, the model rungs' prompt and the intents a
 * model may answer.
 *
 * A domain pack names its adapter (`router` in pack.json; none: the domain's
 * own name) and an installation may name another (`router` in
 * instance.json). A name with no adapter stops the API as it starts.
 */
import { createHash } from "node:crypto";
import type { Intent, IntentClassifier } from "./intent-classifier.js";
import { installationRouterName } from "../domain/domain-pack.js";
import { councilsRouter } from "../domain/routers/councils.js";
import { savingsRouter } from "../domain/routers/savings.js";

export interface RouterAdapter {
  /** The name a pack or an instance uses for it ("savings"). */
  name: string;
  /** The free first rung: the domain's own rules. */
  rules: IntentClassifier;
  /** The model rungs' system prompt. */
  modelPrompt: string;
  /** The intents a model rung may answer; any other answer is rejected as invalid. */
  modelIntents: Intent[];
}

/** Every adapter the core can load, by name. A new domain's adapter is added here. */
export const ROUTER_ADAPTERS: Readonly<Record<string, RouterAdapter>> = {
  savings: savingsRouter,
  councils: councilsRouter,
};

/** The adapter by name, or an error naming the ones there are. */
export function routerAdapter(name: string): RouterAdapter {
  const adapter = ROUTER_ADAPTERS[name];
  if (!adapter) {
    throw new Error(
      `router "${name}" has no adapter; known: ${Object.keys(ROUTER_ADAPTERS).join(", ")}`,
    );
  }
  return adapter;
}

/** This installation's adapter: its instance's choice, else its domain pack's. */
export function installationRouter(env: NodeJS.ProcessEnv = process.env): RouterAdapter {
  return routerAdapter(installationRouterName(env));
}

/**
 * A short fingerprint of an adapter's model prompt, recorded on every trace
 * (roadmap 11), so a reworded prompt, or another domain's, shows as a new
 * version. For savings it is the same value as CLASSIFY_PROMPT_VERSION.
 */
export function routerPromptVersion(adapter: RouterAdapter): string {
  return createHash("sha256").update(adapter.modelPrompt).digest("hex").slice(0, 8);
}
