import type { ChatMessage } from "./types";

/** A model the API reports as having credentials; the API rejects any other id. */
export type OnlineModelOption = {
  id: string;
  label: string;
  provider: "openai" | "azure" | "ollama";
  /** What the model is, from the API's model catalogue (owner ask 2026-11-06). */
  facts?: {
    priceUsd: { input: number; output: number } | null;
    priceNote?: string;
    contextTokens: number | null;
    reasoning: boolean;
    runsWhere: { kind: "local" | "openai" | "azure"; label: string };
    positioning: string;
    retiresOn?: string;
    costTier: "free" | "£" | "££" | "£££" | "?";
    typicalTurnGbp: number | null;
    checkedOn: string;
  };
  /** Median time to a reply on this installation's own turns; null until measured. */
  measured?: { medianMs: number; turns: number } | null;
};

/** The location mark beside a model's name: where the question and evidence go. */
export const WHERE_ICON = { local: "💻", openai: "☁️", azure: "🏢" } as const;

const GBP = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
  maximumSignificantDigits: 2,
});

/**
 * The hover card's lines, in a fixed order: cost, latency, capability, where
 * it runs, limits. Every figure says where it came from; nothing is guessed
 * (latency is "not measured yet" until this installation has timed it).
 */
export function modelFactLines(option: OnlineModelOption): Array<{ label: string; value: string }> {
  const facts = option.facts;
  if (!facts) return [];
  const cost =
    facts.costTier === "free"
      ? "Free: runs on this machine, no charge per call"
      : facts.priceUsd
        ? `${facts.costTier}: about ${GBP.format(facts.typicalTurnGbp ?? 0)} a typical turn ($${facts.priceUsd.input} in / $${facts.priceUsd.output} out per million tokens, list price ${facts.checkedOn})${facts.priceNote ? `; ${facts.priceNote}` : ""}`
        : "Unknown: not in the price list, so the spend ceiling keeps it off until it is priced";
  const latency = option.measured
    ? `${(option.measured.medianMs / 1000).toFixed(1)} s median over ${option.measured.turns} turns here`
    : "Not measured yet on this installation";
  const capability = [
    facts.positioning,
    facts.reasoning ? "Reasoning model (thinks before it answers)." : "",
    facts.contextTokens ? `Reads up to ${facts.contextTokens.toLocaleString("en-GB")} tokens.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return [
    { label: "Cost", value: cost },
    { label: "Latency", value: latency },
    { label: "Capability", value: capability },
    { label: "Runs", value: facts.runsWhere.label },
    {
      label: "Boundaries",
      value: `Words the reply from the checked evidence only: it never picks a tool or adds a figure, and a reply whose figures are not in the evidence is replaced by the checked offline reply.${facts.retiresOn ? ` Retires ${facts.retiresOn}.` : ""}`,
    },
  ];
}

export type ModelChoice = { mode: "offline" } | { mode: "online"; model: string; label: string };

export const OFFLINE_CHOICE: ModelChoice = { mode: "offline" };

export type ModelModeSummary = {
  requested: "offline" | "online";
  used: "offline" | "online";
  model: string | null;
  fallbackReason: string | null;
};

const MAX_HISTORY = 6;

export function modelChoiceLabel(choice: ModelChoice): string {
  return choice.mode === "offline" ? "Offline model" : `Live · ${choice.label}`;
}

/** Recent plain-text turns the live model needs for context; the offline path ignores them. */
export function buildHistory(
  messages: readonly ChatMessage[],
): Array<{ role: "user" | "assistant"; content: string }> {
  return messages
    .filter((message) => message.content.trim() !== "")
    .slice(-MAX_HISTORY)
    .map((message) => ({ role: message.role, content: message.content.slice(0, 2000) }));
}

const FALLBACK_TEXT: Record<string, string> = {
  no_api_key: "no API key is configured on the server",
  model_not_allowed: "that model is not allowed by the server",
  online_model_failed: "the online model did not respond",
  breaker_open: "the online model kept failing, so it is paused for a short while",
  // A Langfuse alert configured as offline-only is firing (e.g. too many ungrounded replies).
  quality_alert: "a quality alert is firing, so live models are paused until it eases",
  model_quota_exhausted: "the online model's quota is used up",
  // Denial-of-wallet guard (paid models only; local models are never limited).
  not_invited: "this access code is not invited to use paid models",
  code_revoked: "this access code no longer has access to paid models",
  daily_allowance_used: "today's allowance of paid-model answers for this access code is used up",
  monthly_ceiling_reached: "this month's budget for paid models is used up",
  model_not_priced: "that model has no price set, so its cost could not be capped",
  // Live grounding check: the model quoted a figure that is not in the customer's data.
  reply_not_grounded:
    "the online model's answer used a figure that is not in your account data, so it was not shown",
};

/** A user-facing note when an online request was answered offline; null when nothing fell back. */
export function fallbackNotice(summary: ModelModeSummary | undefined): string | null {
  if (!summary || summary.requested !== "online" || summary.used === "online") return null;
  const reason = FALLBACK_TEXT[summary.fallbackReason ?? ""] ?? "the online model was unavailable";
  return `Answered with the offline model because ${reason}.`;
}
