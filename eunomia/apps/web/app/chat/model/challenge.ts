import type { Challenge } from "./types";

export type ChallengeRequest = {
  path: string;
  reason: string;
  requestedAction: string;
};

/**
 * Builds the "ask a human to review this" request from the options the API
 * offered with the reply. We prefer the human-review choices and otherwise take
 * the first option the server listed.
 */
export function buildChallengeRequest(challenge: Challenge): ChallengeRequest {
  const normalizedPath = challenge.path.startsWith("/") ? challenge.path : `/${challenge.path}`;
  const path =
    normalizedPath === "/v1/challenges" || normalizedPath === "/api/challenges"
      ? "/api/challenges"
      : normalizedPath;
  const reason = challenge.reasonOptions.includes("needs-human-review")
    ? "needs-human-review"
    : (challenge.reasonOptions[0] ?? "other");
  const requestedAction = challenge.requestedActionOptions.includes("human-review")
    ? "human-review"
    : (challenge.requestedActionOptions[0] ?? "explain");
  return { path, reason, requestedAction };
}
