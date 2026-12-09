import type { Challenge } from "./types";

/** What the person asks for. The call itself always goes to the web server's own `/api/challenges` route, whatever address the reply listed. */
export type ChallengeRequest = {
  reason: string;
  requestedAction: string;
};

/**
 * Builds the "ask a human to review this" request from the options the API
 * offered with the reply. We prefer the human-review choices and otherwise take
 * the first option the server listed.
 */
export function buildChallengeRequest(challenge: Challenge): ChallengeRequest {
  const reason = challenge.reasonOptions.includes("needs-human-review")
    ? "needs-human-review"
    : (challenge.reasonOptions[0] ?? "other");
  const requestedAction = challenge.requestedActionOptions.includes("human-review")
    ? "human-review"
    : (challenge.requestedActionOptions[0] ?? "explain");
  return { reason, requestedAction };
}
