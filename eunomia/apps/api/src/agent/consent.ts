/**
 * Consent the customer gives before the assistant sketches how their savings
 * could be spread. Consent is a structured, versioned answer from a checkbox,
 * never inferred from chat text: the record must show exactly what wording
 * the customer agreed to and when. Change the statement, change the version.
 *
 * The statement names this installation's assistant (docs/
 * installation-extraction.md, fix 2), so the version carries a hash of the
 * filled-in wording: renaming the assistant changes the version, and a
 * customer who agreed to the old name is shown the card again.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { assistantProfileFromEnv, type AssistantProfile } from "./assistant-profile.js";

export const RISK_PROFILES = ["conservative", "balanced", "growth"] as const;

export const PORTFOLIO_CONSENT = {
  type: "portfolio-spread",
  /** The template's own version; the served version adds the filled wording's hash. */
  templateVersion: "portfolio-spread/v2",
  template:
    "I agree that {assistantName} may use my account balances to sketch how my savings could be spread across products for the risk profile I choose. I understand this is an illustration, not a recommendation of which product is best for me, and that a person will check it before I see it.",
  riskProfiles: RISK_PROFILES,
} as const;

/** What the web app sends when the customer ticks the box and continues. */
export const GivenConsent = z.object({
  type: z.literal(PORTFOLIO_CONSENT.type),
  accepted: z.literal(true),
  version: z.string().min(1).max(64),
  riskProfile: z.enum(RISK_PROFILES),
  includeIsa: z.boolean(),
});
export type GivenConsent = z.infer<typeof GivenConsent>;

/** The consent as recorded on the trace and passed to the reviewer. */
export interface ConsentRecord {
  consentId: string;
  type: GivenConsent["type"];
  version: string;
  riskProfile: GivenConsent["riskProfile"];
  includeIsa: boolean;
  /** The exact wording agreed to, as shown on the card; missing on records made before 2026-11-24. */
  statement?: string;
  recordedAt: string;
}

/** The statement and version this installation shows, for its assistant's name. */
export function portfolioConsent(
  profile: Pick<AssistantProfile, "name"> = assistantProfileFromEnv(),
) {
  const statement = PORTFOLIO_CONSENT.template.replace("{assistantName}", profile.name);
  const hash = createHash("sha256").update(statement).digest("hex").slice(0, 12);
  return { statement, version: `${PORTFOLIO_CONSENT.templateVersion}+${hash}` };
}

/** What the consent card shows; sent to the web app as part of the reply. */
export interface ConsentRequest {
  type: typeof PORTFOLIO_CONSENT.type;
  version: string;
  statement: string;
  riskProfiles: readonly string[];
}

export function consentRequest(
  profile: Pick<AssistantProfile, "name"> = assistantProfileFromEnv(),
): ConsentRequest {
  const { statement, version } = portfolioConsent(profile);
  return {
    type: PORTFOLIO_CONSENT.type,
    version,
    statement,
    riskProfiles: [...PORTFOLIO_CONSENT.riskProfiles],
  };
}
