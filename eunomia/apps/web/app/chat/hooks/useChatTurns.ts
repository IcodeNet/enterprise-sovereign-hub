import { type MutableRefObject, useCallback, useEffect, useState } from "react";
import type { AdaptiveMemoryApi } from "./useAdaptiveMemory";
import { withoutAsked } from "../model/adaptive-prompts";
import { authHeaders, ROUTES } from "../model/api";
import { type ChatExtras, postChat } from "../model/chat-transport";
import { failureNotice } from "../model/failure-notice";
import { sleep } from "../model/retry";
import { type FailedTurn, retryDecision, waitSentence } from "../model/turn-retry";
import { maintenanceUntil } from "../model/maintenance";
import { type ModelChoice, buildHistory, fallbackNotice } from "../model/model-mode";
import { buildChallengeRequest } from "../model/challenge";
import type { ApprovalView } from "../model/approval-outcome";
import {
  type TurnProgressCard,
  statusAfterApproval,
  statusFromOutcome,
} from "../model/turn-progress";
import type { ChatMessage, FeedbackReason, GivenConsent } from "../model/types";

/**
 * Every turn of the conversation stays in the pane and the rail: with 8, a
 * set played in one conversation lost its first turns, and the pane could
 * not follow the chat to them (owner, 2026-11-06). Bounded so a very long
 * session cannot grow without end.
 */
const MAX_TURN_CARDS = 200;
/** The request never reached the API, even after trying again by itself. */
const UNREACHABLE_MESSAGE =
  "I couldn't get through just now. Please check your connection and try again.";

/** One turn as sent: kept whole, so a retry sends the same body with the same key. */
type PendingTurn = {
  message: string;
  userMessageId: string;
  acceptedFollowUpPrompt?: string;
  /** Questions asked up to and including this turn, for the reply's pills. */
  askedSoFar: string[];
  extras: ChatExtras;
};

type Options = {
  token: string;
  tokenRef: MutableRefObject<string>;
  /** Applies the token text box and returns the committed token. */
  commitToken: () => string;
  modelChoice: ModelChoice;
  memory: Pick<AdaptiveMemoryApi, "recordReply" | "recordAccepted" | "refreshChallengeState">;
  /** "My goal has changed" / "forget my goal": the reply asks the page to open the goal card. */
  onGoalAction?: (action: "change" | "remove") => void;
  /** Developer view: where the FAQ step searches (the API ignores it with developer tools off). */
  faqSource?: "builtin" | "corpus";
};

function newTurnId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function newMessageId(): string {
  return `msg-${newTurnId()}`;
}

/**
 * The chat conversation: messages, one progress card per request, and the two
 * calls that talk to the API (send a message, ask for human review).
 * Everything resets when the token changes, and replies that come back after a
 * token switch are dropped.
 */
/** What one sent turn came back as, for callers that play questions in a row (the Scenario Player). */
export type SentTurn = {
  /** The HTTP status; 0 when the request never reached the API. */
  status: number;
  intent?: string;
  outcome?: string;
  askedForConsent?: boolean;
  /** The served turn's trace id, so a played turn can be labelled (roadmap 15a). */
  traceId?: string;
};

export function useChatTurns({
  token,
  tokenRef,
  commitToken,
  modelChoice,
  memory,
  onGoalAction,
  faqSource,
}: Options) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [turnProgress, setTurnProgress] = useState<TurnProgressCard[]>([]);
  /** While set, Eunomia is closed for maintenance until then; it clears itself when the time passes. */
  const [maintenance, setMaintenanceUntil] = useState<Date | null>(null);
  useEffect(() => {
    if (!maintenance) return;
    const timer = setTimeout(
      () => setMaintenanceUntil(null),
      Math.max(0, maintenance.getTime() - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [maintenance]);
  const [busy, setBusy] = useState(false);
  const [challengeBusy, setChallengeBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The turn to send again when it failed and trying again can help. */
  const [retryTurn, setRetryTurn] = useState<PendingTurn | null>(null);
  const [modelNotice, setModelNotice] = useState<string | null>(null);
  /** The thread's conversation id; a new thread (new token) starts a new conversation. */
  const [conversationId, setConversationId] = useState(() => crypto.randomUUID());

  useEffect(() => {
    setMessages([]);
    setTurnProgress([]);
    setConversationId(crypto.randomUUID());
  }, [token]);

  /** A fresh thread and conversation for the same customer (the Scenario Player starts each scenario clean). */
  const startNewConversation = useCallback(() => {
    setMessages([]);
    setTurnProgress([]);
    setConversationId(crypto.randomUUID());
  }, []);

  const patchCard = useCallback((turnId: string, patch: Partial<TurnProgressCard>) => {
    setTurnProgress((prev) =>
      prev.map((card) => (card.id === turnId ? { ...card, ...patch } : card)),
    );
  }, []);

  /**
   * Sends one turn, and sends it again by itself while trying again can help
   * (turn-retry.ts). Every send of the turn carries the same Idempotency-Key
   * and the same body, so the API runs it once and replays its reply. The
   * customer's bubble is added once: a Try again resends without a new one.
   */
  const runTurn = useCallback(
    async (turn: PendingTurn, authToken: string, addBubble: boolean): Promise<SentTurn | null> => {
      setBusy(true);
      setError(null);
      setRetryTurn(null);
      setModelNotice(null);
      if (addBubble) {
        setMessages((prev) => [
          ...prev,
          { id: turn.userMessageId, role: "user", content: turn.message },
        ]);
      }
      const turnId = newTurnId();
      setTurnProgress((prev) =>
        [
          {
            id: turnId,
            messageId: turn.userMessageId,
            queryPreview: turn.message,
            startedAt: new Date().toISOString(),
            status: "sending" as const,
            apiReceived: false,
            conversationId: turn.extras.conversationId,
          },
          ...prev,
        ].slice(0, MAX_TURN_CARDS),
      );

      try {
        for (let attempt = 1; ; attempt += 1) {
          let sent: Awaited<ReturnType<typeof postChat>> | null = null;
          try {
            sent = await postChat(authToken, turn.message, turn.extras);
          } catch {
            // Never reached the API (offline, connection dropped): the status below is 0.
          }
          if (sent?.response.ok) {
            const { response, body } = sent;
            const stillCurrent = tokenRef.current === authToken;
            if (stillCurrent) {
              setMessages((prev) => [
                ...prev,
                {
                  id: newMessageId(),
                  role: "assistant",
                  content: body.reply ?? "No reply",
                  traceId: body.traceId,
                  toolCalled: body.toolCalled ?? null,
                  toolResult: body.toolResult ?? null,
                  // Questions asked up to this turn only, so an older reply's pills never change later.
                  hints: withoutAsked(body.hints ?? [], turn.askedSoFar),
                  explanation: body.explanation ?? null,
                  challenge: body.challenge ?? null,
                  consentRequest: body.consentRequest ?? null,
                  writeRequest: body.writeRequest ?? null,
                  goalSuggestion: body.goalSuggestion ?? null,
                },
              ]);
            }
            setModelNotice(fallbackNotice(body.modelMode));
            if (stillCurrent && body.goalAction) onGoalAction?.(body.goalAction);
            memory.recordReply(authToken, body);
            if (turn.acceptedFollowUpPrompt)
              memory.recordAccepted(authToken, turn.acceptedFollowUpPrompt);
            if (stillCurrent) {
              void memory.refreshChallengeState(authToken);
            }
            patchCard(turnId, {
              apiReceived: true,
              status: statusFromOutcome(body.outcome),
              traceId: body.traceId,
              ...(body.approvalId ? { approvalId: body.approvalId } : {}),
              policyDecision: body.policy?.decision,
              toolCalled: body.toolCalled ?? null,
              outcome: body.outcome,
              intent: body.intent,
              classifier: body.classifier ?? null,
              modelUsed: body.modelMode
                ? {
                    mode: body.modelMode.used,
                    model: body.modelMode.model,
                    fallbackReason: body.modelMode.fallbackReason,
                  }
                : undefined,
              telemetry: body.telemetry ?? null,
            });
            return {
              status: response.status,
              intent: body.intent,
              outcome: body.outcome,
              askedForConsent: Boolean(body.consentRequest),
              ...(body.traceId ? { traceId: body.traceId } : {}),
            };
          }

          const status = sent?.response.status ?? 0;
          const body = (sent?.body ?? {}) as FailedTurn["body"] & {
            reply?: string | null;
            error?: string;
          };
          const retryAfter = sent?.response.headers.get("retry-after") ?? null;
          const until = sent ? maintenanceUntil(status, body, retryAfter) : null;
          if (until) {
            // A banner, not an error line: nothing went wrong, Eunomia is closed for a while.
            setMaintenanceUntil(until);
            setRetryTurn(turn);
            patchCard(turnId, { status: "failed", apiReceived: true });
            return { status };
          }
          const decision = retryDecision({ status, body, retryAfter }, attempt);
          // Not when the customer has switched (a new token): their old turn is dropped.
          if (decision.retry && tokenRef.current === authToken) {
            patchCard(turnId, { retries: attempt });
            await sleep(decision.delayMs);
            continue;
          }
          const notice = sent
            ? failureNotice(status, body)
            : { message: UNREACHABLE_MESSAGE, retryable: true };
          const wait =
            !decision.retry && decision.waitMs ? ` ${waitSentence(decision.waitMs)}` : "";
          setError(`${notice.message}${wait}`);
          if (!decision.retry && decision.retryable) setRetryTurn(turn);
          const upstreamUnavailable = status === 502 && body.upstreamUnavailable === true;
          patchCard(turnId, {
            status: "failed",
            apiReceived: sent !== null && !upstreamUnavailable,
          });
          return { status };
        }
      } finally {
        setBusy(false);
      }
    },
    [memory, onGoalAction, patchCard, tokenRef],
  );

  const send = useCallback(
    async (
      messageText: string,
      acceptedFollowUpPrompt?: string,
      consent?: GivenConsent,
      experimentId?: string,
    ): Promise<SentTurn | null> => {
      const trimmed = messageText.trim();
      // Closed for maintenance: nothing is sent until the time on the banner.
      if (!trimmed || busy || (maintenance && maintenance.getTime() > Date.now())) return null;
      const authToken = commitToken();
      if (!authToken) {
        setError("Bearer token is required.");
        return null;
      }
      const asked = messages.filter((m) => m.role === "user").map((m) => m.content);
      return runTurn(
        {
          message: trimmed,
          userMessageId: newMessageId(),
          acceptedFollowUpPrompt,
          askedSoFar: [...asked, trimmed],
          // Fixed for the turn: a retry must send the same body with the same key.
          extras: {
            choice: modelChoice,
            history: buildHistory(messages),
            consent,
            conversationId,
            turnNumber: asked.length + 1,
            idempotencyKey: crypto.randomUUID(),
            ...(experimentId ? { experimentId } : {}),
            ...(faqSource === "corpus" ? { faqSource } : {}),
          },
        },
        authToken,
        true,
      );
    },
    [busy, commitToken, conversationId, faqSource, maintenance, messages, modelChoice, runTurn],
  );

  /** Try again: the failed turn exactly as it was sent, with its key; no second bubble. */
  const retry = useCallback(async (): Promise<SentTurn | null> => {
    if (!retryTurn || busy || (maintenance && maintenance.getTime() > Date.now())) return null;
    const authToken = commitToken();
    if (!authToken) return null;
    return runTurn(retryTurn, authToken, false);
  }, [busy, commitToken, maintenance, retryTurn, runTurn]);

  /**
   * Thumbs up / down on a reply (roadmap 17b). Shown as chosen at once; if the
   * request fails, the choice is undone and the error shown, so the page never
   * claims a vote the server did not record. A thumbs-down may carry a reason.
   */
  const sendFeedback = useCallback(
    async (message: ChatMessage, rating: "up" | "down", reason?: FeedbackReason) => {
      if (!message.traceId) return;
      const previous = { feedback: message.feedback, feedbackReason: message.feedbackReason };
      const mark = (value: Pick<ChatMessage, "feedback" | "feedbackReason">) =>
        setMessages((prev) => prev.map((m) => (m.id === message.id ? { ...m, ...value } : m)));
      mark({ feedback: rating, feedbackReason: reason });
      try {
        const response = await fetch(ROUTES.feedback, {
          method: "POST",
          headers: authHeaders(token, { "Content-Type": "application/json" }),
          body: JSON.stringify({ traceId: message.traceId, rating, ...(reason ? { reason } : {}) }),
        });
        if (!response.ok) throw new Error(`Feedback failed (${response.status})`);
      } catch (feedbackError) {
        mark(previous);
        setError(feedbackError instanceof Error ? feedbackError.message : "Feedback failed");
      }
    },
    [token],
  );

  const requestHumanReview = useCallback(
    async (message: ChatMessage) => {
      const challenge = message.challenge;
      if (!challenge?.traceId) return;
      const request = buildChallengeRequest(challenge);

      setChallengeBusy(challenge.traceId);
      setError(null);
      try {
        // Always the web server's own route, whatever address the reply listed.
        const response = await fetch(ROUTES.challenges, {
          method: "POST",
          headers: authHeaders(token, { "Content-Type": "application/json" }),
          body: JSON.stringify({
            traceId: challenge.traceId,
            reason: request.reason,
            requestedAction: request.requestedAction,
            details: "Requested from chat UI challenge button.",
          }),
        });
        const body = (await response.json()) as { reference?: string; error?: string };
        if (!response.ok) {
          setError(body.error ?? `Challenge request failed (${response.status})`);
          return;
        }
        setMessages((prev) => [
          ...prev,
          {
            id: newMessageId(),
            role: "assistant",
            // Plain words and a short reference to quote; never trace or challenge ids (17b).
            content: body.reference
              ? `Thank you. A person will check this answer and reply through the usual support channels. Your reference is ${body.reference}.`
              : "Thank you. A person will check this answer and reply through the usual support channels.",
          },
        ]);
        void memory.refreshChallengeState(token);
      } catch (requestError) {
        setError(requestError instanceof Error ? requestError.message : "Challenge request failed");
      } finally {
        setChallengeBusy(null);
      }
    },
    [memory, token],
  );

  /** Moves the card whose checkpoint opened this approval on to the reviewer's decision. */
  const resolveApproval = useCallback(
    (approvalId: string, approvalStatus: ApprovalView["status"] | null) => {
      setTurnProgress((prev) =>
        prev.map((card) =>
          card.approvalId === approvalId
            ? { ...card, status: statusAfterApproval(approvalStatus) }
            : card,
        ),
      );
    },
    [],
  );

  /** Adds a reply the API produced outside a turn, such as a reviewer's decision. */
  const appendAssistant = useCallback(
    (content: string, toolResult: ChatMessage["toolResult"] = null) => {
      setMessages((prev) => [
        ...prev,
        { id: newMessageId(), role: "assistant", content, toolResult },
      ]);
    },
    [],
  );

  return {
    messages,
    turnProgress,
    appendAssistant,
    resolveApproval,
    retryMessage: retryTurn?.message ?? null,
    retry,
    busy,
    challengeBusy,
    error,
    modelNotice,
    send,
    startNewConversation,
    requestHumanReview,
    sendFeedback,
    maintenanceUntil: maintenance,
  };
}
