export const CHALLENGE_REASON_OPTIONS = [
  "incorrect-data",
  "missing-context",
  "needs-human-review",
  "policy-concern",
  "other",
] as const;

export const CHALLENGE_REQUESTED_ACTION_OPTIONS = ["explain", "correct", "human-review"] as const;

export const CHALLENGE_STATUS_OPTIONS = ["open", "in_review", "closed"] as const;

export type ChallengeReason = (typeof CHALLENGE_REASON_OPTIONS)[number];
export type ChallengeRequestedAction = (typeof CHALLENGE_REQUESTED_ACTION_OPTIONS)[number];
export type ChallengeStatus = (typeof CHALLENGE_STATUS_OPTIONS)[number];
