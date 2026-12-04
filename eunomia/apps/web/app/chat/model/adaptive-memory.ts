import type { ChatApiResponse } from "./types";

/** What the page remembers about this customer's session, used to pick follow-up prompts. */
export type AdaptiveMemoryState = {
  tokenScope: string;
  recentIntents: string[];
  acceptedFollowUps: string[];
  lastSuccessfulTool: string | null;
  pendingApprovalId: string | null;
  hasPendingApproval: boolean;
  hasOpenChallenge: boolean;
};

export function initialAdaptiveMemory(tokenScope = ""): AdaptiveMemoryState {
  return {
    tokenScope,
    recentIntents: [],
    acceptedFollowUps: [],
    lastSuccessfulTool: null,
    pendingApprovalId: null,
    hasPendingApproval: false,
    hasOpenChallenge: false,
  };
}

function prependUnique(values: string[], next: string, max: number): string[] {
  return [next, ...values.filter((value) => value !== next)].slice(0, max);
}

export function updateAdaptiveMemoryFromReply(
  state: AdaptiveMemoryState,
  body: ChatApiResponse,
): AdaptiveMemoryState {
  const recentIntents = body.intent
    ? prependUnique(state.recentIntents, body.intent, 4)
    : state.recentIntents;
  const replyServed =
    body.outcome === "reply_served" ||
    (body.outcome === undefined && body.policy?.decision !== "deny");
  const lastSuccessfulTool = replyServed
    ? (body.toolCalled ?? state.lastSuccessfulTool)
    : state.lastSuccessfulTool;
  const approvalIsPending = body.approvalStatus === "pending" && Boolean(body.approvalId);
  const pendingApprovalId = approvalIsPending
    ? (body.approvalId ?? null)
    : body.approvalStatus === "pending"
      ? null
      : state.pendingApprovalId;
  const hasPendingApproval = approvalIsPending
    ? true
    : body.approvalStatus === "pending"
      ? false
      : state.hasPendingApproval;

  return { ...state, recentIntents, lastSuccessfulTool, pendingApprovalId, hasPendingApproval };
}

export function recordAcceptedFollowUp(
  state: AdaptiveMemoryState,
  prompt: string,
): AdaptiveMemoryState {
  return { ...state, acceptedFollowUps: prependUnique(state.acceptedFollowUps, prompt, 3) };
}

/** Clears the pending approval, but only if it is still the one we were watching. */
export function clearPendingApproval(
  state: AdaptiveMemoryState,
  approvalId: string,
): AdaptiveMemoryState {
  return state.pendingApprovalId === approvalId
    ? { ...state, pendingApprovalId: null, hasPendingApproval: false }
    : state;
}
