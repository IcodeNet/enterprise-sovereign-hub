import { apiUrl, authHeaders, ROUTES } from "./api";
import type { ModelChoice } from "./model-mode";
import type { ChatApiResponse, GivenConsent, RiskProfile } from "./types";

export type ChatExtras = {
  choice?: ModelChoice;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  /** Only from the consent card's checkbox; never derived from chat text. */
  consent?: GivenConsent;
  /** One id per thread, so traces group this thread's turns as one session. */
  conversationId?: string;
  /** This turn's place in the conversation (1, 2, 3...), for the trace's turn tag. */
  turnNumber?: number;
  /** One per turn, the same on every retry of it: the API runs the turn once (turn-retry.ts). */
  idempotencyKey?: string;
  /** The developer view's experiment the turn is recorded to: a Langfuse tag only (roadmap 15a). */
  experimentId?: string;
  /** Developer view: answer the FAQ from the installation's corpus (roadmap 9). */
  faqSource?: "builtin" | "corpus";
};

/** The customer's choice as a chat line, so the transcript shows what was asked for. */
export function consentSummary(riskProfile: RiskProfile, includeIsa: boolean): string {
  return `Spread my savings (${riskProfile}, ISA ${includeIsa ? "included" : "excluded"})`;
}

export type ChatTransportResult = {
  response: Response;
  body: ChatApiResponse;
};

/**
 * Thin chat transport adapter. The UI talks to one same-origin route (`/api/chat`)
 * while the server-side adapter forwards to `/v1/chat`.
 */
export async function postChat(
  token: string,
  message: string,
  extras: ChatExtras = {},
  fetchImpl: typeof fetch = fetch,
): Promise<ChatTransportResult> {
  const response = await fetchImpl(apiUrl(ROUTES.chat), {
    method: "POST",
    headers: authHeaders(token, {
      "Content-Type": "application/json",
      ...(extras.idempotencyKey ? { "Idempotency-Key": extras.idempotencyKey } : {}),
    }),
    body: JSON.stringify({
      ...(extras.choice?.mode === "online"
        ? { message, mode: "online", model: extras.choice.model, history: extras.history ?? [] }
        : { message }),
      ...(extras.consent ? { consent: extras.consent } : {}),
      ...(extras.conversationId ? { conversationId: extras.conversationId } : {}),
      ...(extras.turnNumber ? { turnNumber: extras.turnNumber } : {}),
      ...(extras.experimentId ? { experimentId: extras.experimentId } : {}),
      ...(extras.faqSource ? { faqSource: extras.faqSource } : {}),
    }),
  });
  // A proxy or gateway error page is not JSON: an empty body, so the status decides.
  const body = (await response.json().catch(() => ({}))) as ChatApiResponse;
  return { response, body };
}
