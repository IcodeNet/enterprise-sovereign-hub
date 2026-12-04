import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type AdaptiveMemoryState,
  clearPendingApproval,
  initialAdaptiveMemory,
  recordAcceptedFollowUp,
  updateAdaptiveMemoryFromReply,
} from "../model/adaptive-memory";
import { promptsForThread } from "../model/adaptive-prompts";
import { apiUrl, authHeaders, ROUTES } from "../model/api";
import type { ChatApiResponse } from "../model/types";

/**
 * Session memory used to suggest follow-up prompts. It resets whenever the
 * token changes, and every update names the token it belongs to so a late
 * reply for a previous customer is ignored.
 */
export function useAdaptiveMemory(token: string) {
  const [memory, setMemory] = useState<AdaptiveMemoryState>(() => initialAdaptiveMemory(token));

  const refreshChallengeState = useCallback(async (authToken: string) => {
    if (!authToken) return;
    try {
      const response = await fetch(apiUrl(ROUTES.challenges), { headers: authHeaders(authToken) });
      if (!response.ok) return;
      const body = (await response.json()) as { items?: Array<{ status?: string }> };
      const hasOpenChallenge = (body.items ?? []).some(
        (item) => item.status === "open" || item.status === "in_review",
      );
      setMemory((prev) => (prev.tokenScope === authToken ? { ...prev, hasOpenChallenge } : prev));
    } catch {
      // best effort only
    }
  }, []);

  useEffect(() => {
    setMemory(initialAdaptiveMemory(token));
    if (token) void refreshChallengeState(token);
  }, [token, refreshChallengeState]);

  const recordReply = useCallback((scope: string, body: ChatApiResponse) => {
    setMemory((prev) =>
      prev.tokenScope !== scope ? prev : updateAdaptiveMemoryFromReply(prev, body),
    );
  }, []);

  const recordAccepted = useCallback((scope: string, prompt: string) => {
    setMemory((prev) => (prev.tokenScope !== scope ? prev : recordAcceptedFollowUp(prev, prompt)));
  }, []);

  const clearApproval = useCallback((approvalId: string) => {
    setMemory((prev) => clearPendingApproval(prev, approvalId));
  }, []);

  const promptsFor = useCallback(
    (threadIsEmpty: boolean, asked: string[] = []) =>
      promptsForThread(memory, threadIsEmpty, asked),
    [memory],
  );

  const pendingApprovalId = memory.pendingApprovalId;
  return useMemo(
    () => ({
      promptsFor,
      pendingApprovalId,
      recordReply,
      recordAccepted,
      clearApproval,
      refreshChallengeState,
    }),
    [
      promptsFor,
      pendingApprovalId,
      recordReply,
      recordAccepted,
      clearApproval,
      refreshChallengeState,
    ],
  );
}

export type AdaptiveMemoryApi = ReturnType<typeof useAdaptiveMemory>;
