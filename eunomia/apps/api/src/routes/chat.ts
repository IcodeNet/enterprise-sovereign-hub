import { goalsFeatureFor, type GoalReader } from "../domain/goals-feature.js";
import { noAlerts, type AlertGuard } from "../alerts/alert-guard.js";
import { memoryHandoffChannel, type HandoffChannel } from "../care/handoff.js";
import { idempotencyHooks, IdempotentReplies } from "../shared/idempotent-replies.js";
import { devToolsEnabled } from "../shared/dev-tools.js";
import { historyMessages, type ConversationStore } from "../conversation/store.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { composeOutputGuard, type GuardrailResult } from "../guardrails/guardrails.js";
import {
  availableOnlineModels,
  createOpenAIComposer,
  type OnlineComposer,
} from "../agent/online-composer.js";
import type { LlmCall } from "../agent/llm-call.js";
import { installationId } from "../dev/labels.js";
import { defaultFaqSource, turnFaq, type FaqSource } from "../knowledge/corpus-faq.js";
import { domainPack, installationBranding, installationSettings } from "../domain/domain-pack.js";
import { turnContext } from "../trace/run-context.js";
import { evaluateIntentPolicy } from "../agent/action-policy.js";
import type { ApprovalService } from "../approval/service.js";
import type { PolicyAuditService } from "../policy-audit/service.js";
import type { PolicyAuditRecord } from "../policy-audit/contracts.js";
import { authenticateRequest } from "../auth/auth.js";
import type { TraceService } from "../trace/service.js";
import { buildChallenge, buildExplanation } from "./chat-support.js";
import { GivenConsent, portfolioConsent, type ConsentRecord } from "../agent/consent.js";
import {
  AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS,
  persistTurnOutcomeWithPolicy,
  requestArrivedAt,
} from "./turn-outcome.js";
import {
  breakersFromEnv,
  tallyTurnRecords,
  type ChatTurnContext,
  type ChatTurnDeps,
  type FinalizedChatResponse,
  type GuardrailVerdictSummary,
  type Turn,
  type TurnOutcome,
  type TurnRecord,
  type TurnReply,
  type TurnTally,
} from "./chat-turn.js";
import type { ReviewOutbox } from "../review/review-outbox.js";
import { flagFor } from "../review/live-flags.js";
import { BreakerRegistry } from "../shared/circuit-breaker.js";
import { runTurn, sharedTurnPorts } from "./turn-runner.js";
import type { WriteService } from "../writes/service.js";
import { noopTurnTelemetry, type TurnTelemetry } from "../trace/turn-telemetry.js";
import { principalIdForToken, unguardedSpend, type SpendGuard } from "../spend/spend-guard.js";
import { rateLimitedResponse, type CustomerRateLimiter } from "../shared/rate-limit.js";
import { turnRecordRef } from "../shared/turn-facts.js";
import {
  overloadedResponse,
  refuseWhenFull,
  withTurnSlot,
  type TurnSlots,
} from "../shared/turn-slots.js";

const ChatRequest = z.object({
  message: z.string().min(1).max(2000),
  /** Online mode is opt-in per request; offline deterministic replies stay the default. */
  mode: z.enum(["offline", "online"]).optional(),
  model: z.string().min(1).max(64).optional(),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(2000) }))
    .max(6)
    .optional(),
  /**
   * The conversation this message belongs to, made by the web app once per
   * thread. Traces group turns by it (Langfuse sessions). Optional for older
   * clients: a turn without one is traced as its own one-turn session.
   */
  conversationId: z.string().uuid().optional(),
  /**
   * This turn's place in the conversation, as the web app counts it. Used only
   * where the server keeps no conversations; with a conversation store the
   * server numbers turns itself (roadmap item 11). Only a trace tag.
   */
  turnNumber: z.number().int().min(1).max(999).optional(),
  /** Set by the consent card's checkbox, never by chat text. */
  consent: GivenConsent.optional(),
  /**
   * The developer view's experiment this turn is recorded to (roadmap 15a):
   * only a Langfuse tag, so the experiment's turns can be found there.
   * Ignored wherever developer tools are off.
   */
  experimentId: z
    .string()
    .regex(/^[a-z0-9-]{1,80}$/)
    .optional(),
  /**
   * Where the FAQ step searches (roadmap 9, owner ask 2026-11-06): Eunomia's
   * built-in passages or the installation's own corpus. Developer view
   * only; ignored wherever developer tools are off.
   */
  faqSource: z.enum(["builtin", "corpus"]).optional(),
  /**
   * A scored dataset row played by the developer view's server-side scorer
   * (docs/scenario-player-loop.md, step 3). Its turn reaches no live feed and
   * pages no person; a held-out row also leaves no trace, so it is never shown
   * to the person fixing. Ignored wherever developer tools are off.
   */
  scoredPlay: z.enum(["visible", "held-out"]).optional(),
});

interface ChatRouteOptions {
  /** The process's in-flight turn limit, shared with the other doors; none in most route tests. */
  turnSlots?: TurnSlots;
  strictAuditOutcomes?: Set<PolicyAuditRecord["outcome"]>;
  outputGuardCheck?: (reply: string) => GuardrailResult;
  exposeGuardrailVerdict?: boolean;
  /** Test seam for the live-model reply composer. */
  onlineComposer?: OnlineComposer;
  /** Backward-compat alias while callers migrate to outputGuardCheck. */
  outputGuardOverride?: (reply: string) => GuardrailResult;
  /** Test seam: replace chosen turn ports. */
  turnDepsOverride?: Partial<ChatTurnDeps>;
  turnDeadlineMs?: number;
  rateLimiter?: CustomerRateLimiter;
  /** Where turn spans go; nothing is traced when absent. */
  turnTelemetry?: TurnTelemetry;
  /** Denial-of-wallet guard; the server always passes one (unguarded only in route tests). */
  spendGuard?: SpendGuard;
  /** Langfuse alerts that pause live models; none in route tests. */
  alertGuard?: AlertGuard;
  /** Developer tools (roadmap 18); default from the environment, off in production. */
  devTools?: boolean;
  /**
   * Where flagged live turns go to be labelled (docs/scenario-player-loop.md,
   * step 11): the review outbox, which delivers them to Langfuse. None in
   * route tests and wherever Langfuse is not configured.
   */
  flaggedTurns?: Pick<ReviewOutbox, "submit" | "submitScore"> | null;
  /** Server-owned conversations (roadmap 11); without it, the browser's copy is used as before. */
  conversations?: ConversationStore;
  /** Where complaints and customers who need care are handed to a person (roadmap 13). */
  handoff?: HandoffChannel;
  /** Replies kept per Idempotency-Key; a fresh store per app when not given. */
  idempotentReplies?: IdempotentReplies;
  /** The customer's saved goals (owner decisions 2026-11-04); none in route tests that do not need them. */
  goals?: GoalReader;
  /** The platform's writes, offered as a card web chat can show (docs/platform-tools.md, Writes). */
  writes?: WriteService;
}

interface GuardrailEvaluationAvailability {
  available: boolean;
  reason: "deterministic_guardrails_only" | "evaluation_stage_present";
}

interface EvalMetadata {
  guardrailVerdict: GuardrailVerdictSummary;
  guardrailEvaluation: GuardrailEvaluationAvailability;
}

interface ChatResponseParts extends FinalizedChatResponse {
  traceId: string;
  telemetry?: {
    turnId: string;
    outcome: PolicyAuditRecord["outcome"];
    latencyMs: number;
    model: string | null;
    toolName: string | null;
    policyDecision: "allow" | "deny";
    degradationReason: string | null;
    classifierPrimaryAttempted: boolean | null;
    classifierPrimaryAttempts: number | null;
    classifierFallbackUsed: boolean | null;
    errorClass: string | null;
    llmCalls: LlmCall[];
    /** Recorded consent on this turn, shown in the observability pane. */
    consent: ConsentRecord | null;
    stages: {
      guardrail: { status: "ok" | "blocked" | "skipped"; durationMs: number | null };
      classifier: { status: "ok" | "blocked" | "skipped"; durationMs: number | null };
      policy: { status: "ok" | "blocked" | "skipped"; durationMs: number | null };
      tool: { status: "ok" | "blocked" | "skipped"; durationMs: number | null };
      compose: { status: "ok" | "blocked" | "skipped"; durationMs: number | null };
    };
  };
  evalMetadata?: EvalMetadata;
}

/**
 * Suggested next questions: the agent's own where the domain says so
 * (savings), otherwise the platform's starter questions, so a council never
 * offers "What is my balance?" (docs/installation-extraction.md, fix 1).
 */
function domainHints<T>(hints: T): T {
  if (domainPack(installationSettings().domain).features.suggestions === "agent") return hints;
  return installationBranding().starterQuestions.map((question, index) => ({
    id: `hint-domain-${index}`,
    label: question,
    prompt: question,
  })) as T;
}

/** One place that decides the JSON shape every chat reply has. */
function buildChatResponse(parts: ChatResponseParts, devTools: boolean) {
  const explained = parts.explanationTool ?? { result: null, name: null };
  const reply = {
    reply: parts.reply,
    outcome: parts.outcome,
    intent: parts.intent,
    policy: parts.policy,
    toolCalled: parts.toolCalled,
    toolResult: parts.toolResult,
    hints: domainHints(parts.hints),
    classifier: parts.classifier,
    degradation: {
      active: parts.degradationReason !== null,
      reason: parts.degradationReason,
    },
    classifierUsage: parts.classifierUsage,
    modelMode: parts.modelMode,
    telemetry: parts.telemetry ?? null,
    evalMetadata: parts.evalMetadata,
    consentRequest: parts.consentRequest,
    writeRequest: parts.writeRequest,
    // Customer-facing (a question under the reply), so it stays when developer tools are off.
    goalSuggestion: parts.goalSuggestion,
    goalAction: parts.goalAction,
    explanation: buildExplanation(explained.result, explained.name, parts.traceId),
    challenge: buildChallenge(parts.traceId),
    traceId: parts.traceId,
  };
  if (devTools) return reply;
  // Developer tools off (production): no stage timings or model calls, no explanation, no classifier internals.
  const {
    telemetry: _telemetry,
    explanation: _explanation,
    classifierUsage: _usage,
    ...customerReply
  } = reply;
  return customerReply;
}

/**
 * The answer when the process is full (back-pressure, shared/turn-slots.ts),
 * from the route's early check or from the handler's own slot check, before
 * the rate limiter counts the turn or anything is read or written.
 */
function refuseOverloaded(reply: FastifyReply) {
  const traceId = randomUUID();
  const refused = overloadedResponse(traceId);
  return reply
    .status(503)
    .header("x-trace-id", traceId)
    .headers(refused.headers)
    .send(refused.body);
}

export function registerChatRoutes(
  app: FastifyInstance,
  approvalService: ApprovalService,
  traceService: TraceService,
  policyAuditService: PolicyAuditService,
  options: ChatRouteOptions = {},
): void {
  const strictAuditOutcomes =
    options.strictAuditOutcomes ?? new Set<PolicyAuditRecord["outcome"]>();
  const outputGuardHook = options.outputGuardCheck ?? options.outputGuardOverride;
  const exposeGuardrailVerdict = options.exposeGuardrailVerdict === true;
  const outputGuardCheck = composeOutputGuard(outputGuardHook);
  const onlineComposer = options.onlineComposer ?? createOpenAIComposer();
  const turnBreakers = new BreakerRegistry(breakersFromEnv());
  const turnTelemetry = options.turnTelemetry ?? noopTurnTelemetry;
  const deps: ChatTurnDeps = {
    ...sharedTurnPorts(),
    evaluateIntentPolicy,
    createPendingApproval: (input) => approvalService.createPending(input),
    outputGuardCheck,
    onlineComposer,
    configuredModels: () => availableOnlineModels().map((option) => option.id),
    composerIsTestDouble: options.onlineComposer !== undefined,
    log: app.log,
    breakers: turnBreakers,
    spendGuard: options.spendGuard ?? unguardedSpend,
    alerts: options.alertGuard ?? noAlerts,
    handoff: options.handoff ?? memoryHandoffChannel(),
    ...(options.writes ? { writes: options.writes } : {}),
    ...options.turnDepsOverride,
  };

  const handleChatTurn = (request: FastifyRequest, reply: FastifyReply) =>
    withTurnSlot(
      options.turnSlots,
      () => refuseOverloaded(reply),
      () => runChatTurn(request, reply),
    );

  const runChatTurn = async (request: FastifyRequest, reply: FastifyReply) => {
    const traceId = randomUUID();
    const turnStartedAt = Date.now();
    reply.header("x-trace-id", traceId);
    const auditUnavailable = () =>
      reply
        .status(503)
        .header("retry-after", String(AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS))
        .send({ error: "audit persistence unavailable", traceId });

    // Over the per-customer limit: refuse before any work is done.
    const decision = options.rateLimiter?.take(request.user.customerId) ?? { allowed: true };
    if (!decision.allowed) {
      const limited = rateLimitedResponse(decision.retryAfterSeconds, traceId);
      return reply.status(429).headers(limited.headers).send(limited.body);
    }

    const parsed = ChatRequest.safeParse(request.body);
    if (parsed.success === false) {
      await traceService.record({
        traceId,
        customerId: request.user.customerId,
        intent: "invalid_request",
        outcome: "invalid_request",
        latencyMs: Date.now() - turnStartedAt,
        model: null,
        toolName: null,
        policyDecision: "deny",
        errorClass: "validation_error",
      });
      return reply
        .status(400)
        .send({ error: "invalid request", issues: parsed.error.issues, traceId });
    }

    const {
      message,
      mode,
      model: requestedModel,
      history,
      consent,
      conversationId,
      turnNumber,
      experimentId,
      faqSource: askedFaqSource,
      scoredPlay: askedScoredPlay,
    } = parsed.data;
    const scoredPlay = (options.devTools ?? devToolsEnabled()) ? askedScoredPlay : undefined;
    const faqSource: FaqSource =
      askedFaqSource && (options.devTools ?? devToolsEnabled())
        ? askedFaqSource
        : defaultFaqSource();
    const { search: faqSearch, source: faqUsed } = await turnFaq(faqSource, (error) =>
      request.log.error({ err: error, alert: true }, "FAQ corpus unavailable; not used"),
    );
    // Consent to wording the customer was not shown is no consent: the card must be shown again.
    const currentConsent = portfolioConsent();
    if (consent && consent.version !== currentConsent.version) {
      return reply.status(409).send({
        error: "consent wording has changed; please review it again",
        currentVersion: currentConsent.version,
        traceId,
      });
    }
    const customerId = request.user.customerId;
    /**
     * Roadmap 11: the conversation is read from the server's own store. One
     * that belongs to someone else is refused, never read or extended; the
     * server numbers the turn and supplies the history the model sees.
     */
    const conversations = options.conversations;
    const conversation =
      conversations && conversationId ? await conversations.get(conversationId) : null;
    if (conversation && conversation.customerId !== customerId) {
      return reply.status(404).send({ error: "conversation not found", traceId });
    }
    const serverTurnNumber = conversations ? (conversation?.turns.length ?? 0) + 1 : turnNumber;
    const turnHistory = conversations ? historyMessages(conversation) : (history ?? []);
    const turn: Turn = {
      traceId,
      customerId,
      startedAt: turnStartedAt,
      principalId: principalIdForToken(request.user.tokenId),
    };
    const guardrailEvaluation: GuardrailEvaluationAvailability = {
      available: false,
      reason: "deterministic_guardrails_only",
    };

    const buildEvalMetadata = (
      guardrailVerdict: GuardrailVerdictSummary,
    ): EvalMetadata | undefined => {
      if (!exposeGuardrailVerdict) {
        return undefined;
      }
      return {
        guardrailVerdict,
        guardrailEvaluation,
      };
    };
    const finalizeTurn = async (
      { stageRail, llmCalls, replyChecks, guardrailVerdict }: TurnTally,
      outcome: TurnOutcome,
      response: FinalizedChatResponse,
      extra: Record<string, unknown> = {},
      onPersisted?: () => void,
    ) => {
      const latencyMs = Date.now() - turn.startedAt;
      const persisted = await persistTurnOutcomeWithPolicy({
        app,
        requestArrivedAt: requestArrivedAt(reply),
        traceService,
        policyAuditService,
        strictAuditOutcomes,
        turn,
        outcome: outcome.outcome,
        intent: outcome.intent,
        model: outcome.model,
        toolName: outcome.toolName,
        policy: outcome.policy,
        degradationReason: outcome.degradationReason,
        classifierPrimaryAttempted: outcome.classifierUsage?.primaryAttempted ?? null,
        classifierPrimaryAttempts: outcome.classifierUsage?.primaryAttempts ?? null,
        classifierFallbackUsed: outcome.classifierUsage?.fallbackUsed ?? null,
        errorClass: outcome.errorClass,
        llmCalls,
        replyChecks,
        consent: outcome.consent ?? null,
        goal: turnRecordRef(goal),
        latencyMs,
        writeTrace: outcome.writeTrace,
      });
      if (persisted === false) {
        return auditUnavailable();
      }
      onPersisted?.();
      const telemetry = {
        turnId: turn.traceId,
        outcome: outcome.outcome,
        latencyMs,
        model: outcome.model,
        toolName: outcome.toolName,
        policyDecision: outcome.policy.decision,
        degradationReason: outcome.degradationReason,
        classifierPrimaryAttempted: outcome.classifierUsage?.primaryAttempted ?? null,
        classifierPrimaryAttempts: outcome.classifierUsage?.primaryAttempts ?? null,
        classifierFallbackUsed: outcome.classifierUsage?.fallbackUsed ?? null,
        errorClass: outcome.errorClass ?? null,
        llmCalls,
        consent: outcome.consent ?? null,
        stages: stageRail,
      };
      return reply.send({
        ...buildChatResponse(
          {
            ...response,
            traceId,
            telemetry,
            evalMetadata: buildEvalMetadata(guardrailVerdict),
          },
          options.devTools ?? devToolsEnabled(),
        ),
        ...extra,
      });
    };

    /**
     * The goal is context, not a precondition: if it cannot be read the turn
     * goes on without it, says so in the log, and the trace records no goal.
     */
    const goal = options.goals
      ? await options.goals.current(customerId).catch((error: unknown) => {
          request.log.warn({ traceId, err: error }, "goal could not be read; turn runs without it");
          return null;
        })
      : null;
    const ctx: ChatTurnContext = {
      turn,
      channel: {
        receivedMessage: "chat turn received",
        approvalKeyPrefix: "chat",
        liveModels: "per-request",
      },
      message,
      mode,
      requestedModel,
      history: turnHistory,
      previousIntent: conversation?.turns.at(-1)?.intent,
      previousMessage: conversation?.turns.at(-1)?.userMessage,
      ...(faqSearch ? { faqSearch } : {}),
      consent,
      goal,
    };
    const sendTurnReply = async (turnReply: TurnReply, records: readonly TurnRecord[]) => {
      if (turnReply.kind === "finalize") {
        /**
         * An implicit goal is only ever a question (owner decision 2026-11-04),
         * offered on an answered turn when the customer has no goal or a
         * different one, never alongside a consent card.
         */
        // Only where the domain has goals (docs/installation-extraction.md, fix 1);
        // goals on with no feature registered throws rather than dropping the cue.
        const cue =
          goalsFeatureFor(domainPack(installationSettings().domain).features.goals)?.detectCue(
            message,
          ) ?? null;
        const suggest =
          cue !== null &&
          turnReply.outcome.outcome === "reply_served" &&
          !turnReply.response.consentRequest &&
          !turnReply.response.writeRequest &&
          goal?.purpose !== cue.purpose;
        return finalizeTurn(
          tallyTurnRecords(records),
          turnReply.outcome,
          suggest
            ? {
                ...turnReply.response,
                goalSuggestion: { purpose: cue.purpose, sentence: cue.sentence },
              }
            : turnReply.response,
          turnReply.extra,
          turnReply.onPersisted,
        );
      }
      // Same audit write as before: the misconfiguration row carries no model calls or latency.
      const outcome = turnReply.outcome;
      const persisted = await persistTurnOutcomeWithPolicy({
        app,
        requestArrivedAt: requestArrivedAt(reply),
        traceService,
        policyAuditService,
        strictAuditOutcomes,
        turn,
        outcome: outcome.outcome,
        intent: outcome.intent,
        model: outcome.model,
        toolName: outcome.toolName,
        policy: outcome.policy,
        degradationReason: outcome.degradationReason,
        classifierPrimaryAttempted: outcome.classifierUsage?.primaryAttempted ?? null,
        classifierPrimaryAttempts: outcome.classifierUsage?.primaryAttempts ?? null,
        classifierFallbackUsed: outcome.classifierUsage?.fallbackUsed ?? null,
        errorClass: outcome.errorClass ?? null,
        writeTrace: outcome.writeTrace,
      });
      if (persisted === false) {
        return auditUnavailable();
      }
      return reply.status(turnReply.status).send(turnReply.body);
    };
    const traceStart = {
      traceId,
      sessionId: conversationId ?? traceId,
      ...(serverTurnNumber === undefined ? {} : { turnNumber: serverTurnNumber }),
      customerId: turn.customerId,
      channel: "chat" as const,
      input: [{ role: "user" as const, content: message }],
      goal: turnRecordRef(goal),
      ...(experimentId && (options.devTools ?? devToolsEnabled()) ? { experimentId } : {}),
    };
    /**
     * A live turn a person should label joins the "Flagged live turns" queue
     * (step 11). Never for a turn the developer tools play, and never in the
     * way of the reply: delivery goes through the outbox, failures are logged.
     */
    const flagForLabelling = (turnReply: TurnReply) => {
      const flagged = options.flaggedTurns;
      if (!flagged) return;
      const reason = flagFor({
        outcome: turnReply.outcome.outcome,
        modelMode: turnReply.kind === "finalize" ? (turnReply.response.modelMode ?? null) : null,
        played: scoredPlay !== undefined || traceStart.experimentId !== undefined,
      });
      if (!reason) return;
      void Promise.all([
        flagged.submit("flagged", traceId),
        flagged.submitScore({
          id: `live-flag-${traceId}`,
          traceId,
          name: "live_flag",
          value: reason,
          dataType: "CATEGORICAL",
        }),
      ]).catch((error: unknown) =>
        app.log.error(
          { alert: true, errorClass: "flagged_turn_not_queued", traceId, err: error },
          "could not queue a flagged live turn for labelling",
        ),
      );
    };
    const playDeps: ChatTurnDeps = scoredPlay
      ? { ...deps, publish: () => {}, handoff: memoryHandoffChannel() }
      : deps;
    const playTelemetry = scoredPlay === "held-out" ? noopTurnTelemetry : turnTelemetry;
    return playTelemetry.inTurn(traceStart, async (root) => {
      const { turnReply, records } = await runTurn({
        ctx,
        deps: playDeps,
        telemetry: playTelemetry,
        root,
        log: app.log,
        ...(options.turnDeadlineMs === undefined ? {} : { deadlineMs: options.turnDeadlineMs }),
        finishMetadata: { mode: mode ?? "offline" },
      });
      flagForLabelling(turnReply);
      if (conversations && conversationId && turnReply.kind === "finalize") {
        try {
          await conversations.appendTurn(conversationId, customerId, {
            at: new Date().toISOString(),
            traceId,
            userMessage: message,
            reply: turnReply.response.reply,
            intent: turnReply.response.intent,
            toolCalled: turnReply.response.toolCalled,
            card: turnReply.response.toolResult
              ? {
                  title: turnReply.response.toolResult.title,
                  rows: turnReply.response.toolResult.rows.map(({ label, value }) => ({
                    label,
                    value,
                  })),
                }
              : null,
            context: turnContext({
              modelMode: turnReply.response.modelMode,
              classifier: turnReply.response.classifier ?? undefined,
              installation: installationId(),
              faqSource: faqUsed,
            }),
          });
        } catch (error) {
          // The answer stands; a lost history line is logged for the owner, never shown as a failed turn.
          app.log.error(
            { alert: true, errorClass: "conversation_store_failed", traceId, err: error },
            "could not append the turn to the conversation",
          );
        }
      }
      return sendTurnReply(turnReply, records);
    });
  };

  // A retried turn (same Idempotency-Key) gets the first run's reply, never a second run.
  const idempotency = idempotencyHooks(options.idempotentReplies ?? new IdempotentReplies());
  app.post(
    "/v1/chat",
    {
      /**
       * Back-pressure (shared/turn-slots.ts): with the process full, refused
       * at once, before sign-in, the Idempotency-Key or the rate limiter;
       * the handler takes the slot itself. A 503 is never kept for its
       * Idempotency-Key, so the retry runs the turn.
       */
      onRequest: refuseWhenFull(options.turnSlots, refuseOverloaded),
      preHandler: [authenticateRequest, idempotency.preHandler],
      onSend: idempotency.onSend,
      onResponse: idempotency.onResponse,
    },
    handleChatTurn,
  );
  /** Lets the UI offer only models that have credentials, so "live" always means live. */
  // The model picker is a developer tool: with developer tools off the route does not exist.
  if (options.devTools ?? devToolsEnabled()) {
    app.get("/v1/models", { preHandler: authenticateRequest }, async (_request, reply) => {
      // Latency is measured on this installation's own turns, never taken from a vendor.
      const measured = await traceService.latencyByModel().catch(() => new Map());
      return reply.send({
        models: availableOnlineModels().map((option) => ({
          ...option,
          measured: measured.get(option.id) ?? null,
        })),
      });
    });
  }
}
