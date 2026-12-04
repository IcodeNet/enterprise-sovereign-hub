/**
 * What each live model is (owner ask 2026-11-06: hovering a model must show
 * its cost, latency, capability, boundaries and where it runs, so the
 * difference is obvious before choosing it). One place for prices too: the
 * spend guard's ceiling reads them from here.
 *
 * Prices are OpenAI's standard list prices per million tokens in US dollars,
 * short context, read from https://developers.openai.com/api/docs/pricing on
 * 2026-11-06 (each model's page agrees). Retirement dates from
 * https://developers.openai.com/api/docs/deprecations, same day. Re-check
 * before a cloud deployment; a price here is a fact with a date, not a
 * constant.
 *
 * Latency is never written here: it is measured from this installation's own
 * turns (the /v1/models route adds it), because a vendor's speed says
 * nothing about our prompt, our region or our load.
 */

export const CATALOGUE_CHECKED_ON = "2026-11-06";
const PRICING_SOURCE = "https://developers.openai.com/api/docs/pricing";

/** The rough pound value of a dollar used for the spend ceiling (as before, checked 2026-11-03). */
export const GBP_PER_USD = 0.8;

/**
 * The shape of an ordinary composed turn, for a comparable cost per turn:
 * the evidence and history in, a few sentences out. Measured turns vary;
 * this is only for the £ / ££ / £££ marks.
 */
export const TYPICAL_TURN_TOKENS = { input: 2_500, output: 250 };

export interface ModelFacts {
  /** USD per million tokens; null for a model that costs nothing per call (local). */
  priceUsd: { input: number; output: number } | null;
  priceSource?: string;
  /** Tokens the model can read at once; null when not published for the model. */
  contextTokens: number | null;
  /** A reasoning model: thinks before answering, takes no temperature (checked 2026-11-06). */
  reasoning: boolean;
  /** Where the customer's question and the evidence are processed. */
  runsWhere: { kind: "local" | "openai" | "azure"; label: string };
  /** The vendor's own one-line description, quoted. */
  positioning: string;
  /** The last day it can be called, when the vendor has announced one. */
  retiresOn?: string;
  /** A promotional price and when it ends. */
  priceNote?: string;
}

const OPENAI_CLOUD = {
  kind: "openai" as const,
  label:
    "OpenAI's cloud: the question and the evidence leave this installation; where they are processed is not constrained unless the OpenAI project uses data residency (US or EU)",
};

export const MODEL_CATALOGUE: Record<string, ModelFacts> = {
  "gpt-6-luna": {
    priceUsd: { input: 0.1, output: 0.5 },
    contextTokens: 1_050_000,
    reasoning: true,
    runsWhere: OPENAI_CLOUD,
    positioning: "Our most efficient model for focused, high-volume tasks.",
  },
  "gpt-6.1-terra": {
    priceUsd: { input: 1, output: 5 },
    contextTokens: 1_050_000,
    reasoning: true,
    runsWhere: OPENAI_CLOUD,
    positioning:
      "A fast, efficient model for visual reasoning, precise computer use, and clear, natural writing.",
  },
  "gpt-6.1-sol": {
    priceUsd: { input: 2, output: 10 },
    contextTokens: 1_050_000,
    reasoning: true,
    runsWhere: OPENAI_CLOUD,
    positioning: "Near-Astra performance for complex work at a lower cost.",
  },
  "gpt-6-astra": {
    priceUsd: { input: 10, output: 50 },
    contextTokens: 1_050_000,
    reasoning: true,
    runsWhere: OPENAI_CLOUD,
    positioning: "Our most capable model for the most demanding work.",
  },
  // Kept for old traces and the spend ledger; no longer offered by default.
  "gpt-4o-mini": {
    priceUsd: { input: 0.15, output: 0.6 },
    contextTokens: null,
    reasoning: false,
    runsWhere: OPENAI_CLOUD,
    positioning: "Earlier small model.",
    retiresOn: "2027-01-14",
  },
  "gpt-4o": {
    priceUsd: { input: 2.5, output: 10 },
    contextTokens: null,
    reasoning: false,
    runsWhere: OPENAI_CLOUD,
    positioning: "Earlier flagship model.",
    retiresOn: "2027-01-14",
  },
};

/** The hosted models offered when EUNOMIA_ONLINE_MODELS is not set: cheapest to most capable. */
export const DEFAULT_OPENAI_MODELS = ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra"];

const LOCAL_FACTS: ModelFacts = {
  priceUsd: null,
  contextTokens: null,
  reasoning: false,
  runsWhere: {
    kind: "local",
    label: "This machine (Ollama): nothing leaves it",
  },
  positioning: "A local model from the evaluation panel; free per call, slower on a laptop.",
};

/**
 * The facts for any offered model id: the catalogue for OpenAI ids, the
 * local entry for `ollama:` ids, and for an Azure deployment or an id not in
 * the catalogue, only what is certain (no price, so the spend guard keeps it
 * off until it is priced).
 */
export function factsFor(id: string): ModelFacts {
  if (id.startsWith("ollama:")) return LOCAL_FACTS;
  const known = MODEL_CATALOGUE[id];
  if (known) return { priceSource: PRICING_SOURCE, ...known };
  if (id.startsWith("azure:")) {
    return {
      priceUsd: null,
      contextTokens: null,
      reasoning: false,
      runsWhere: {
        kind: "azure",
        label: "Your Azure OpenAI resource, in the region it was created in",
      },
      positioning: "An Azure OpenAI deployment: priced and described by its own contract.",
    };
  }
  return {
    priceUsd: null,
    contextTokens: null,
    reasoning: false,
    runsWhere: OPENAI_CLOUD,
    positioning: "Not in the catalogue: price and limits unknown.",
  };
}

/** Pounds for one typical turn; 0 for a local model, null when the price is unknown. */
export function typicalTurnGbp(facts: ModelFacts, local: boolean): number | null {
  if (local) return 0;
  if (!facts.priceUsd) return null;
  const usd =
    (TYPICAL_TURN_TOKENS.input * facts.priceUsd.input +
      TYPICAL_TURN_TOKENS.output * facts.priceUsd.output) /
    1_000_000;
  return usd * GBP_PER_USD;
}

/** "free", "£" (under a tenth of a penny a turn), "££" (under a penny), "£££" (a penny or more), "?" unknown. */
export function costTier(turnGbp: number | null): "free" | "£" | "££" | "£££" | "?" {
  if (turnGbp === null) return "?";
  if (turnGbp === 0) return "free";
  if (turnGbp < 0.001) return "£";
  if (turnGbp < 0.01) return "££";
  return "£££";
}

/** To a millionth of a pound: 0.1 x 0.8 is 0.08, not 0.08000000000000002. */
const pounds = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

/** The spend guard's prices in pounds per million tokens, from the catalogue. */
export function catalogueGbpPrices(): Record<
  string,
  { inputPerMillion: number; outputPerMillion: number }
> {
  return Object.fromEntries(
    Object.entries(MODEL_CATALOGUE)
      .filter(([, facts]) => facts.priceUsd !== null)
      .map(([id, facts]) => [
        id,
        {
          inputPerMillion: pounds(facts.priceUsd!.input * GBP_PER_USD),
          outputPerMillion: pounds(facts.priceUsd!.output * GBP_PER_USD),
        },
      ]),
  );
}
