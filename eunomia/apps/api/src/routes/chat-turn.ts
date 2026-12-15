/**
 * One chat turn as a declared list of pipeline steps (M3). Each step does one
 * job and either continues with an updated context or halts with the turn's
 * reply; the route only parses the request, runs the steps, then persists and
 * sends whatever reply a step halted with. Everything a step talks to arrives
 * through `ChatTurnDeps`, so a step can be tested alone with fakes.
 *
 * Behaviour is pinned by the golden turns (golden-turns.test.ts): moving code
 * here must not change a single response or audit row.
 */
import {
  goalsFeature,
  goalsFeatureFor,
  type GoalAction,
  type GoalsFeature,
  type SavedGoal,
} from "../domain/goals-feature.js";
import {
  pipeline,
  verifyAll,
  type StepResult,
  type TypedStep,
  type VerifierVerdict,
} from "@eunomia/pipeline";
import { ToolContractError } from "@eunomia/tools/kit";
import type { AlertGuard } from "../alerts/alert-guard.js";
import { answerCompleteness } from "../verify/answer-completeness.js";
import { LIVE_REPLY_VERIFIERS } from "../verify/live-grounding.js";
import { renderSeenReply } from "../trace/rendered-reply.js";
import { isFreeModel, type SpendDecision, type SpendGuard } from "../spend/spend-guard.js";
import {
  composeMessages,
  DEFAULT_ONLINE_MODELS,
  ProviderError,
  providerOf,
  type HistoryMessage,
  type OnlineComposer,
} from "../agent/online-composer.js";
import type { DependencyBreakers } from "../shared/circuit-breaker.js";
import type { LlmCall, TokenUsage } from "../agent/llm-call.js";
import type { FaqSearch } from "@eunomia/tools/kit";
import { MODEL_CATALOGUE } from "../agent/model-catalogue.js";
import { intentInDomain, type DomainPack } from "../domain/domain-pack.js";
import type { InstallationLocale } from "../domain/locale.js";
import { answerRecord, recordToolFor, recordTools, type RecordSource } from "../domain/records.js";
import { writeFor } from "../domain/writes.js";
import type { WriteCard, WriteService } from "../writes/service.js";
import {
  followUpIntent,
  type ClassifierProviderUsage,
  type IntentClassification,
} from "../agent/intent-classifier.js";
import type { IntentPolicyDecision } from "../agent/action-policy.js";
import {
  consentRequest,
  portfolioConsent,
  type ConsentRecord,
  type ConsentRequest,
  type GivenConsent,
} from "../agent/consent.js";
import type { ApprovalRecord } from "../approval/store.js";
import {
  clarifyingQuestion,
  type AgentRunResult,
  type ToolResult,
} from "../agent/eunomia-agent.js";
import type { GuardrailResult } from "../guardrails/guardrails.js";
import { safeFallbackReply } from "../guardrails/guardrails.js";
import { detectCareSignal, type CareSignal } from "../care/care-signals.js";
import { handoffReply, type HandoffChannel } from "../care/handoff.js";
import { ERROR_CATALOGUE, errorClassOf, errorReplyBody, TurnError } from "../errors/catalogue.js";
import type { PolicyAuditRecord } from "../policy-audit/contracts.js";
import type { RealtimeEvent } from "../realtime/event-bus.js";
import {
  adviceDeclineReply,
  adviceHints,
  safeHints,
  summarisePolicyDecision,
  type PolicySummary,
} from "./chat-support.js";

/** What identifies one chat turn across trace, audit and the response. */
export interface Turn {
  traceId: string;
  customerId: string;
  startedAt: number;
  /**
   * Who the paid-model allowance is counted under: a hash of the access code
   * (sign-in token) for web chat, the channel for inbound. Missing means no
   * paid model runs (fail closed).
   */
  principalId?: string;
}

/** The facts a finished turn writes to the trace log and the policy audit log. */
export interface TurnOutcome {
  outcome: PolicyAuditRecord["outcome"];
  intent: string;
  model: string | null;
  toolName: string | null;
  policy: PolicySummary;
  degradationReason: string | null;
  classifierUsage: ClassifierProviderUsage | null;
  errorClass?: string | null;
  /** The policy-misconfiguration path has never written a trace row; keep it that way. */
  writeTrace?: boolean;
  /** Recorded consent, written to the trace with this turn. */
  consent?: ConsentRecord | null;
}

export interface ModelModeSummary {
  requested: "offline" | "online";
  used: "offline" | "online";
  model: string | null;
  /** Why an online request was served offline; null when nothing fell back. */
  fallbackReason: string | null;
  /** Set when the live check refused the model's reply: which check and why. */
  verdict?: { verifierId: string; category: string; reason: string };
}

/** Everything a chat reply carries except the trace id and telemetry the route adds. */
export interface FinalizedChatResponse {
  reply: string;
  outcome: PolicyAuditRecord["outcome"];
  intent: string;
  policy: PolicySummary;
  toolCalled: string | null;
  toolResult: ToolResult | { title: string; rows: { label: string; value: string }[] } | null;
  hints: unknown[];
  explanationTool?: { result: ToolResult | null; name: string | null };
  classifier: string | null;
  degradationReason: string | null;
  classifierUsage: ClassifierProviderUsage | null;
  modelMode?: ModelModeSummary;
  /** Present when the turn stops to ask for consent; the web app shows it as a checkbox card. */
  consentRequest?: ConsentRequest;
  /** Present when the turn offers a write; the web app shows it as a card with a Confirm button. */
  writeRequest?: WriteCard;
  /** An implicit goal, offered as a question only; the web app shows Yes / No thanks under the reply. */
  goalSuggestion?: { purpose: string; sentence: string };
  /** "My goal has changed" opens the goal card; "forget my goal" asks to confirm removal there. */
  goalAction?: GoalAction;
}

/** How a turn ends: persisted and sent as a chat reply, or a bare HTTP error after persisting. */
export type TurnReply =
  | {
      kind: "finalize";
      outcome: TurnOutcome;
      response: FinalizedChatResponse;
      extra?: Record<string, unknown>;
      onPersisted?: () => void;
    }
  | {
      kind: "error";
      outcome: TurnOutcome;
      status: number;
      body: Record<string, unknown>;
    };

/** What a turn's root trace span records when the turn ends: the reply and the facts traces are filtered by. */
export function turnTraceFinish(turnReply: TurnReply): {
  output: unknown;
  metadata: Record<string, string>;
} {
  const outcome = turnReply.outcome;
  /**
   * Chat-message shape on both ends of the turn (the input is the customer's
   * message as { role: "user" }): Langfuse's session view replays a
   * conversation only from role-labelled messages, and showed "This trace has
   * no messages" for the old { reply, outcome } object (owner report
   * 2026-11-04). The outcome and error class stay in the metadata. The
   * assistant message is everything the customer was shown, not only the
   * sentence: the card, its table or chart figures, the consent card and the
   * suggested questions (renderSeenReply), so the trace is a full record.
   */
  const replyText =
    turnReply.kind === "finalize"
      ? renderSeenReply(turnReply.response)
      : typeof turnReply.body.reply === "string"
        ? turnReply.body.reply
        : "(no reply shown)";
  return {
    output: [{ role: "assistant", content: replyText }],
    metadata: {
      intent: outcome.intent,
      outcome: outcome.outcome,
      toolName: outcome.toolName ?? "none",
      policyDecision: outcome.policy.decision,
      model: outcome.model ?? "none",
      errorClass: outcome.errorClass ?? "none",
    },
  };
}

export type StageStatus = "ok" | "blocked" | "skipped";

export interface StageTiming {
  status: StageStatus;
  durationMs: number | null;
}

export interface StageRail {
  guardrail: StageTiming;
  classifier: StageTiming;
  policy: StageTiming;
  tool: StageTiming;
  compose: StageTiming;
}

export interface GuardrailVerdictSummary {
  mode: "deterministic_pattern";
  input: { evaluated: boolean; allowed: boolean; reason: string | null };
  output: { evaluated: boolean; allowed: boolean | null; reason: string | null };
}

/**
 * What one step did, returned with its result instead of written into shared
 * objects (design review section 13). The runner collects them in order and
 * the route adds them up with tallyTurnRecords for the telemetry; a later
 * record for the same stage or guardrail side replaces an earlier one.
 */
export type TurnRecord =
  | { kind: "stage"; stage: keyof StageRail; timing: StageTiming }
  | { kind: "llm_call"; call: LlmCall }
  /** One check of a model-written reply, passed or failed, with the reply it judged. */
  | { kind: "verifier"; verdict: VerifierVerdict; reply: string }
  | {
      kind: "guardrail";
      side: "input" | "output";
      verdict: { evaluated: boolean; allowed: boolean; reason: string | null };
    };

export interface TurnTally {
  stageRail: StageRail;
  llmCalls: LlmCall[];
  /** Each check of a model-written reply, passed or failed; becomes a Langfuse score. */
  replyChecks: Array<{ verifierId: string; passed: boolean }>;
  guardrailVerdict: GuardrailVerdictSummary;
}

const skipped = (): StageTiming => ({ status: "skipped", durationMs: null });

/** Adds up a turn's records; a stage no step reported stays "skipped". */
export function tallyTurnRecords(records: readonly TurnRecord[]): TurnTally {
  const tally: TurnTally = {
    stageRail: {
      guardrail: skipped(),
      classifier: skipped(),
      policy: skipped(),
      tool: skipped(),
      compose: skipped(),
    },
    llmCalls: [],
    replyChecks: [],
    guardrailVerdict: {
      mode: "deterministic_pattern",
      input: { evaluated: false, allowed: false, reason: null },
      output: { evaluated: false, allowed: null, reason: null },
    },
  };
  for (const record of records) {
    if (record.kind === "stage") tally.stageRail[record.stage] = record.timing;
    // The tally goes into the HTTP response and the local trace: metadata only, never the prompt or reply.
    else if (record.kind === "llm_call") {
      const { exchange: _exchange, ...metadata } = record.call;
      tally.llmCalls.push(metadata);
    } else if (record.kind === "guardrail") tally.guardrailVerdict[record.side] = record.verdict;
    else {
      tally.replyChecks.push({
        verifierId: record.verdict.verifierId,
        passed: record.verdict.passed,
      });
    }
  }
  return tally;
}

const stage = (
  name: keyof StageRail,
  status: StageStatus,
  durationMs: number | null,
): TurnRecord => ({
  kind: "stage",
  stage: name,
  timing: { status, durationMs },
});

const guardrailRecord = (side: "input" | "output", check: GuardrailResult): TurnRecord => ({
  kind: "guardrail",
  side,
  verdict: { evaluated: true, allowed: check.allowed, reason: check.reason ?? null },
});

/** What differs between channels (web chat, inbound bots) inside the shared steps. */
export interface TurnChannel {
  /** Wording of the "turn received" event, e.g. "[telegram] inbound message accepted". */
  receivedMessage: string;
  /** Approval idempotency keys start with this, so channels never share a pending approval. */
  approvalKeyPrefix: string;
  /**
   * When live models may run. "per-request": only when the turn asked for
   * online mode (the web chat's Offline/Online switch), so offline means no
   * model calls at all. "configured": whatever the deployment configured.
   */
  liveModels: "per-request" | "configured";
}

export interface ChatTurnContext {
  turn: Turn;
  /** The turn's deadline, handed to every port that waits on the network. */
  signal?: AbortSignal;
  channel: TurnChannel;
  message: string;
  mode: "offline" | "online" | undefined;
  requestedModel: string | undefined;
  history: HistoryMessage[];
  /** The previous turn's intent in this conversation, from the server's store (roadmap 11). */
  previousIntent?: string;
  /** The previous turn's question, from the same store. */
  previousMessage?: string;
  /** Where the FAQ step searches, when the developer view chose (roadmap 9); missing: built-in. */
  faqSearch?: FaqSearch;
  /** Set by check-spend: whether paid models may run this turn, and why not. */
  spend?: SpendDecision;
  /** Set by classify-intent. */
  classification?: IntentClassification;
  /** Set by check-policy. */
  policyDecision?: IntentPolicyDecision;
  policy?: PolicySummary;
  /** Set by run-tool: the tool's result, its evidence and the offline reply. */
  result?: AgentRunResult;
  /** Set by compose-reply. */
  modelMode?: ModelModeSummary;
  /** Set by compose-reply: the reply built from the evidence alone, served if a model's reply fails a check. */
  offlineReply?: string;
  /** Consent the customer gave with this request (checkbox card), if any. */
  consent?: GivenConsent;
  /** Set by require-consent once the given consent is recorded. */
  consentRecord?: ConsentRecord;
  /** The customer's saved goal in force, read once by the route; null when none is saved. */
  goal?: SavedGoal | null;
}

/**
 * One context type per stage (design review section 1). Each step declares the
 * stage it needs and the stage it produces, and TURN_STEPS is built with
 * pipeline().andThen(...), so a step placed before the one that feeds it does not
 * compile. ChatTurnContext stays the loose "any stage" view for code that runs
 * whatever stage a turn reached (the failure path, the routes, tests).
 */
export type TurnBase = Omit<
  ChatTurnContext,
  | "spend"
  | "classification"
  | "policyDecision"
  | "policy"
  | "result"
  | "modelMode"
  | "offlineReply"
  | "consentRecord"
>;
export type SpendChecked = TurnBase & { spend: SpendDecision };
export type Classified = SpendChecked & { classification: IntentClassification };
export type Allowed = Classified & { policyDecision: IntentPolicyDecision; policy: PolicySummary };
export type Consented = Allowed & { consentRecord?: ConsentRecord };
export type Tooled = Consented & { result: AgentRunResult };
export type Composed = Tooled & { modelMode: ModelModeSummary; offlineReply: string };

/** The ports a chat turn's steps use; the route wires real ones, tests pass fakes. */
export interface ChatTurnDeps {
  /** The installation's domain pack; missing: every intent (Eunomia's savings domain). */
  domainPack?: DomainPack;
  /** How the installation writes money and dates (fix 8); missing: the core's. */
  locale?: InstallationLocale;
  precheckInput(message: string): GuardrailResult;
  classifyIntent(
    message: string,
    ctx: { customerId: string },
    options: { allowModels: boolean | "free"; signal?: AbortSignal },
  ): Promise<IntentClassification>;
  evaluateIntentPolicy(intent: IntentClassification["intent"]): IntentPolicyDecision;
  createPendingApproval(input: {
    customerId: string;
    actionType: IntentPolicyDecision["approvalActionType"] & string;
    payload: Record<string, unknown>;
    idempotencyKey: string;
  }): Promise<ApprovalRecord>;
  outputGuardCheck(reply: string): GuardrailResult;
  runAgent(
    message: string,
    ctx: {
      customerId: string;
      previousIntent?: string;
      previousMessage?: string;
      faqSearch?: FaqSearch;
      /** The turn's deadline, so the tools' platform data reads stop waiting when it passes. */
      signal?: AbortSignal;
    },
    classification: IntentClassification,
  ): Promise<AgentRunResult>;
  onlineComposer: OnlineComposer;
  /** Model ids with credentials; empty means no live model is configured. */
  configuredModels(): string[];
  /** A test composer stands in for real providers, so the default model names are allowed. */
  composerIsTestDouble: boolean;
  publish(event: RealtimeEvent): void;
  log: {
    info(obj: object, msg: string): void;
    warn(obj: object, msg: string): void;
    error(obj: object, msg: string): void;
  };
  now(): number;
  isoNow(): string;
  newId(): string;
  /**
   * One circuit breaker per dependency ("compose:<model>", "tool:<intent>"),
   * shared across turns, and across API copies when kept in PostgreSQL.
   */
  breakers: DependencyBreakers;
  /** Waits before a retry; stops early if the turn's deadline passes. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** Denial-of-wallet guard: daily allowance per access code and the monthly ceiling. */
  spendGuard: SpendGuard;
  /** Langfuse alerts: while an offline-only alert fires, no live model is used. */
  alerts: AlertGuard;
  /** Where a complaint or a customer who needs care is handed to a person (roadmap 13). */
  handoff: HandoffChannel;
  /** The fixed reply for someone this installation cannot serve; null to run the turn as normal. */
  outOfScopeReply?(customerId: string): string | null;
  /** The platform's own systems for record questions (its tools.json); missing: no record tool runs. */
  records?: RecordSource;
  /**
   * The platform's writes (giving notice), offered as a card. Only a channel
   * that can show the card and its Confirm button passes it (web chat);
   * missing: no write is ever offered, and the question goes on as before.
   */
  writes?: Pick<WriteService, "bound" | "offer">;
}

/** Pause before the single retry of a tool read. */
export const TOOL_RETRY_BACKOFF_MS = 150;

/** A sleep that ends early (rejecting) when the turn's deadline passes. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** A turn step: from the stage it needs to the stage it produces. */
export type ChatTurnStep<In, Out> = TypedStep<In, Out, ChatTurnDeps, TurnReply, TurnRecord>;

export function publishGuardrailBlock(deps: ChatTurnDeps, turn: Turn, message: string): void {
  deps.publish({
    type: "guardrail_blocked",
    customerId: turn.customerId,
    traceId: turn.traceId,
    timestamp: deps.isoNow(),
    message,
  });
}

const composeRecord = (deps: ChatTurnDeps, startedAt: number): TurnRecord =>
  stage("compose", "ok", deps.now() - startedAt);

/** The facts a halting step knows; buildTurnReply fills in the rest. */
export interface TurnReplyFacts {
  outcome: TurnOutcome["outcome"];
  intent: string;
  /** The classifier (or tool run) that named the intent; null when none ran. */
  classifier: string | null;
  /** Source of the degradation reason and usage; null when no classification ran. */
  classification: IntentClassification | null;
  policy: PolicySummary;
  reply: string;
  hints: unknown[];
  toolCalled?: string | null;
  toolResult?: FinalizedChatResponse["toolResult"];
  /** Offer "why this answer" for the tool's result. */
  explain?: boolean;
  errorClass?: string | null;
  consent?: ConsentRecord | null;
  modelMode?: ModelModeSummary;
  consentRequest?: ConsentRequest;
  writeRequest?: WriteCard;
  extra?: Record<string, unknown>;
  onPersisted?: () => void;
}

/**
 * One place that fills the fields every halting reply shares (design review
 * section 13), so the audit outcome and the customer response cannot drift
 * apart: the same intent, classifier, policy and degradation reach both.
 */
export function buildTurnReply(facts: TurnReplyFacts): TurnReply {
  const toolCalled = facts.toolCalled ?? null;
  const toolResult = facts.toolResult ?? null;
  const degradationReason = facts.classification?.degradationReason ?? null;
  const classifierUsage = facts.classification?.providerUsage ?? null;
  return {
    kind: "finalize",
    outcome: {
      outcome: facts.outcome,
      intent: facts.intent,
      model: facts.classifier,
      toolName: toolCalled,
      policy: facts.policy,
      degradationReason,
      classifierUsage,
      errorClass: facts.errorClass ?? null,
      ...(facts.consent === undefined ? {} : { consent: facts.consent }),
    },
    response: {
      reply: facts.reply,
      outcome: facts.outcome,
      intent: facts.intent,
      policy: facts.policy,
      toolCalled,
      toolResult,
      hints: facts.hints,
      ...(facts.explain ? { explanationTool: { result: toolResult, name: toolCalled } } : {}),
      classifier: facts.classifier,
      degradationReason,
      classifierUsage,
      ...(facts.modelMode ? { modelMode: facts.modelMode } : {}),
      ...(facts.consentRequest ? { consentRequest: facts.consentRequest } : {}),
      ...(facts.writeRequest ? { writeRequest: facts.writeRequest } : {}),
    },
    ...(facts.extra ? { extra: facts.extra } : {}),
    ...(facts.onPersisted ? { onPersisted: facts.onPersisted } : {}),
  };
}

/**
 * A complaint, a vulnerable customer or an urgent risk goes to a person
 * (roadmap 13), before any tool or model: the request is saved first, then
 * the customer is told, with a reference. No figures, no advice.
 */
async function handToPerson(
  ctx: TurnBase,
  deps: ChatTurnDeps,
  care: CareSignal,
  records: TurnRecord[],
): Promise<StepResult<TurnBase, TurnReply, TurnRecord>> {
  const { turn } = ctx;
  const startedAt = deps.now();
  const request = await deps.handoff.open({
    handoffId: deps.newId(),
    traceId: turn.traceId,
    customerId: turn.customerId,
    kind: care.kind,
    cue: care.cue,
    message: ctx.message,
    createdAt: deps.isoNow(),
  });
  deps.log.warn(
    { traceId: turn.traceId, kind: care.kind, cue: care.cue, reference: request.reference },
    "handed to a person",
  );
  deps.publish({
    type: "handed_to_person",
    customerId: turn.customerId,
    traceId: turn.traceId,
    timestamp: deps.isoNow(),
    message: `Handed to a person (${care.kind}): "${care.cue}"`,
  });
  records.push(composeRecord(deps, startedAt));
  return {
    kind: "halt",
    reason: "handed_to_person",
    records,
    reply: buildTurnReply({
      outcome: "handed_to_person",
      intent: "care",
      classifier: null,
      classification: null,
      policy: {
        riskTier: care.kind === "urgent_risk" ? "high" : "medium",
        actionClass: "sensitive",
        requiresReviewerApproval: false,
        decision: "allow",
      },
      reply: handoffReply(care.kind, request.reference),
      hints: safeHints(deps.domainPack),
      extra: { handoff: { kind: care.kind, reference: request.reference } },
    }),
  };
}

/**
 * "My goal has changed" or "forget my goal" (owner decisions 2026-11-04): a
 * short reply, and the web opens the goal card or its removal question. No
 * tool, no model, and nothing changes until the customer acts on the card.
 */
function answerGoalCommand(
  ctx: TurnBase,
  deps: ChatTurnDeps,
  goals: GoalsFeature,
  command: GoalAction,
  records: TurnRecord[],
): StepResult<TurnBase, TurnReply, TurnRecord> {
  const startedAt = deps.now();
  const hasGoal = Boolean(ctx.goal);
  records.push(composeRecord(deps, startedAt));
  const reply = buildTurnReply({
    outcome: "reply_served",
    intent: "goal",
    classifier: null,
    classification: null,
    policy: {
      riskTier: "low",
      actionClass: "read",
      requiresReviewerApproval: false,
      decision: "allow",
    },
    reply: goals.commandReply(command, hasGoal),
    hints: safeHints(deps.domainPack),
  });
  // Removing nothing needs no card; everything else opens it.
  const goalAction = command === "remove" && !hasGoal ? undefined : command;
  if (reply.kind === "finalize" && goalAction) reply.response = { ...reply.response, goalAction };
  return { kind: "halt", reason: "reply_served", records, reply };
}

/**
 * Someone this installation cannot serve, such as a resident of another
 * council (owner, 2026-11-08: every question, since council tax, bins and
 * planning all depend on the property). A fixed rule, so no search and no
 * model; it comes after the care check, so a person in difficulty still
 * reaches a person.
 */
function answerOutOfScope(
  deps: ChatTurnDeps,
  reply: string,
  records: TurnRecord[],
): StepResult<TurnBase, TurnReply, TurnRecord> {
  records.push(composeRecord(deps, deps.now()));
  return {
    kind: "halt",
    reason: "reply_served",
    records,
    reply: buildTurnReply({
      outcome: "reply_served",
      intent: "out_of_scope",
      classifier: null,
      classification: null,
      policy: {
        riskTier: "low",
        actionClass: "read",
        requiresReviewerApproval: false,
        decision: "allow",
      },
      reply,
      hints: safeHints(deps.domainPack),
    }),
  };
}

/** Records the turn as received, then screens the message; a blocked message ends the turn. */
export const screenInput: ChatTurnStep<TurnBase, TurnBase> = {
  id: "screen-input",
  async run(ctx, deps) {
    const { turn } = ctx;
    deps.publish({
      type: "turn_received",
      customerId: turn.customerId,
      traceId: turn.traceId,
      timestamp: deps.isoNow(),
      message: ctx.channel.receivedMessage,
    });

    const startedAt = deps.now();
    const inputCheck = deps.precheckInput(ctx.message);
    const records = [
      guardrailRecord("input", inputCheck),
      stage("guardrail", inputCheck.allowed ? "ok" : "blocked", deps.now() - startedAt),
    ];
    if (inputCheck.allowed) {
      const care = detectCareSignal(ctx.message);
      if (care) return handToPerson(ctx, deps, care, records);
      // "My goal has changed": only where the domain has goals (a council resident gets no savings goal flow).
      // Goals on with no feature registered throws rather than dropping the command.
      const goals = goalsFeatureFor(deps.domainPack?.features.goals);
      const command = goals?.detectCommand(ctx.message) ?? null;
      if (goals && command) return answerGoalCommand(ctx, deps, goals, command, records);
      const outOfScope = deps.outOfScopeReply?.(turn.customerId);
      if (outOfScope) return answerOutOfScope(deps, outOfScope, records);
      return { kind: "continue", ctx, records };
    }

    deps.log.info(
      { traceId: turn.traceId, reason: inputCheck.reason },
      "blocked at input guardrail",
    );
    publishGuardrailBlock(deps, turn, `Input blocked: ${inputCheck.reason}`);
    const composeStartedAt = deps.now();
    const policy: PolicySummary = {
      riskTier: "high",
      actionClass: "sensitive",
      requiresReviewerApproval: false,
      decision: "deny",
    };
    records.push(composeRecord(deps, composeStartedAt));
    return {
      kind: "halt",
      reason: "input_blocked",
      records,
      reply: buildTurnReply({
        outcome: "input_blocked",
        intent: "blocked",
        classifier: null,
        classification: null,
        policy,
        reply: safeFallbackReply(),
        hints: safeHints(deps.domainPack),
        errorClass: inputCheck.reason,
      }),
    };
  },
};

/**
 * Decides once per turn whether paid models may run, before any of them is
 * called (plan, "Cloud demo and denial of wallet"). A turn that may use a
 * paid model reserves one turn of its code's daily allowance here; the
 * classifier and the composer then obey the decision. Local models are free,
 * so a turn that asks for one reserves nothing.
 */
/** Whether this turn may call live models at all: asked for online, or a channel configured for them. */
function liveModelsAllowed(ctx: Pick<TurnBase, "channel" | "mode">): boolean {
  return ctx.channel.liveModels === "configured" || ctx.mode === "online";
}

export const checkSpend: ChatTurnStep<TurnBase, SpendChecked> = {
  id: "check-spend",
  async run(ctx, deps) {
    const liveAllowed = liveModelsAllowed(ctx);
    const model = ctx.requestedModel ?? deps.configuredModels()[0];
    const wantsPaid = liveAllowed && !(model !== undefined && isFreeModel(model));
    let spend: SpendDecision = { paidAllowed: false, reason: null };
    if (wantsPaid) {
      spend =
        ctx.turn.principalId === undefined
          ? { paidAllowed: false, reason: "not_invited" }
          : await deps.spendGuard.reserve(ctx.turn.principalId);
    }
    return { kind: "continue", ctx: { ...ctx, spend } };
  },
};

/** Works out what the customer is asking for; the result routes every later step. */
export const classifyIntent: ChatTurnStep<SpendChecked, Classified> = {
  id: "classify-intent",
  async run(ctx, deps) {
    const startedAt = deps.now();
    /**
     * Paid classifier rungs run only when check-spend allowed it. Free (local)
     * rungs run on any turn that may use live models: a turn that asked for a
     * local model reserves nothing, so before this (2026-11-06) its
     * paidAllowed was false and even a local classifier ladder never ran.
     * A firing offline-only alert pauses every live model, the classifier's too.
     */
    const allowModels =
      deps.alerts.onlineBlockedBy() !== null
        ? false
        : ctx.spend.paidAllowed
          ? true
          : liveModelsAllowed(ctx)
            ? "free"
            : false;
    const classified = await deps.classifyIntent(
      ctx.message,
      { customerId: ctx.turn.customerId },
      { allowModels, signal: ctx.signal },
    );
    /**
     * "and before?" or "no, I meant the notice account" is not understood
     * alone; after a lookup it continues that lookup (roadmap 11c, found by
     * the conversation eval 2026-11-06).
     */
    const continued = followUpIntent(ctx.message, classified, ctx.previousIntent);
    const followed = continued
      ? { ...classified, intent: continued, classifier: `${classified.classifier}+follow-up` }
      : classified;
    /**
     * The installation's domain decides which intents can run at all (roadmap
     * 15, M8): a council installation never reads accounts, whatever the rules
     * matched; a question outside its pack goes to its fallback (the FAQ).
     */
    const inDomain = deps.domainPack ? intentInDomain(followed.intent, deps.domainPack) : null;
    const domained = inDomain
      ? {
          ...followed,
          intent: inDomain,
          classifier: `${followed.classifier}+domain`,
          candidates: undefined,
        }
      : followed;
    /**
     * A question about the customer's own record ("what's my council tax
     * balance?") goes to the domain's record tool, whatever the general rules
     * made of it: they were written for savings (docs/platform-tools.md). A
     * "record" turn with no tool named (a follow-up) goes to the fallback.
     */
    const platformRecords = deps.records;
    const recordTool = platformRecords
      ? recordToolFor(ctx.message, deps.domainPack, (tool) => platformRecords.bound(tool))
      : null;
    /**
     * A request for a change the platform has bound ("give notice on my
     * notice account") is offered as a card, whatever the general rules made
     * of it; a question about notice ("how much notice do I need?") is left
     * to them by the pack's phrases.
     */
    const platformWrites = deps.writes;
    const write = platformWrites
      ? writeFor(ctx.message, deps.domainPack, (name) => platformWrites.bound(name))
      : null;
    const classification = write
      ? {
          ...domained,
          intent: "write" as const,
          classifier: `${domained.classifier}+write`,
          candidates: undefined,
          write,
        }
      : recordTool
        ? {
            ...domained,
            intent: "record" as const,
            classifier: `${domained.classifier}+record`,
            candidates: undefined,
            recordTool,
          }
        : domained.intent === "record" || domained.intent === "write"
          ? {
              ...domained,
              intent: deps.domainPack?.fallbackIntent ?? ("unknown" as const),
              classifier: `${domained.classifier}+domain`,
            }
          : domained;
    const records: TurnRecord[] = [
      stage("classifier", "ok", deps.now() - startedAt),
      ...(classification.llmCalls ?? []).map((call): TurnRecord => ({ kind: "llm_call", call })),
    ];
    return { kind: "continue", ctx: { ...ctx, classification }, records };
  },
};

/** Decides whether this intent may proceed; a denied intent ends the turn with the safe reply. */
export const checkPolicy: ChatTurnStep<Classified, Allowed> = {
  id: "check-policy",
  async run(ctx, deps) {
    const classification = ctx.classification;
    const startedAt = deps.now();
    const policyDecision = deps.evaluateIntentPolicy(classification.intent);
    const policyRecord = stage(
      "policy",
      policyDecision.allowed ? "ok" : "blocked",
      deps.now() - startedAt,
    );
    const policy = summarisePolicyDecision(policyDecision);
    if (policyDecision.allowed) {
      return { kind: "continue", ctx: { ...ctx, policyDecision, policy }, records: [policyRecord] };
    }

    const clarify =
      classification.intent === "unknown" ? clarifyingQuestion(classification.candidates) : null;
    // A request for personal advice gets the warm decline, not the generic refusal.
    const advice = classification.intent === "advice";
    const composeStartedAt = deps.now();
    return {
      kind: "halt",
      reason: "policy_denied",
      records: [policyRecord, composeRecord(deps, composeStartedAt)],
      reply: buildTurnReply({
        outcome: "policy_denied",
        intent: classification.intent,
        classifier: classification.classifier,
        classification,
        policy,
        // Still denied (no tool runs); when the meanings are known, the refusal asks which (roadmap 4).
        reply: advice ? adviceDeclineReply() : (clarify?.reply ?? safeFallbackReply()),
        hints: advice
          ? adviceHints(deps.domainPack)
          : (clarify?.hints ?? safeHints(deps.domainPack)),
        errorClass: policyDecision.reason,
      }),
    };
  },
};

/**
 * What the customer reads while a reviewer checks their request: what happens
 * next, in plain words, and that nothing else is needed from them.
 */
function approvalWaitingReply(actionType: string, approvalId: string): string {
  const reference = approvalId.slice(0, 8);
  if (actionType === "portfolio_spread") {
    return `Thanks, your consent is recorded. A reviewer will check the spread, and it will appear here once approved. There's nothing else you need to do. (Reference ${reference})`;
  }
  return `This needs a reviewer's approval before it runs. You'll see the result here once it's approved. There's nothing else you need to do. (Reference ${reference})`;
}

/** Intents that may only run on the customer's explicit, recorded consent. */
const CONSENT_REQUIRED_INTENTS = new Set(["portfolio"]);

/**
 * Sketching how a customer's savings could be spread uses their balances for
 * a personal illustration, so it needs their explicit consent first. Without
 * it the turn stops at a consent card (no data read, no tool run); with it the
 * consent is recorded on the turn and the reviewer step takes over.
 */
export const requireConsent: ChatTurnStep<Allowed, Consented> = {
  id: "require-consent",
  async run(ctx, deps) {
    const classification = ctx.classification;
    if (!CONSENT_REQUIRED_INTENTS.has(classification.intent)) return { kind: "continue", ctx };
    const { turn } = ctx;

    const current = portfolioConsent();
    // Consent to wording other than this installation's current statement is no consent.
    if (ctx.consent && ctx.consent.version === current.version) {
      const consentRecord: ConsentRecord = {
        consentId: deps.newId(),
        type: ctx.consent.type,
        version: ctx.consent.version,
        riskProfile: ctx.consent.riskProfile,
        includeIsa: ctx.consent.includeIsa,
        statement: current.statement,
        recordedAt: deps.isoNow(),
      };
      deps.publish({
        type: "consent_recorded",
        customerId: turn.customerId,
        traceId: turn.traceId,
        timestamp: consentRecord.recordedAt,
        message: `Consent recorded: ${consentRecord.version} (${consentRecord.riskProfile}, ISA ${consentRecord.includeIsa ? "included" : "excluded"})`,
      });
      return { kind: "continue", ctx: { ...ctx, consentRecord } };
    }

    const request = consentRequest();
    deps.publish({
      type: "consent_requested",
      customerId: turn.customerId,
      traceId: turn.traceId,
      timestamp: deps.isoNow(),
      message: `Consent requested: ${request.version}`,
    });
    const policy = ctx.policy;
    return {
      kind: "halt",
      reason: "consent_requested",
      records: [composeRecord(deps, deps.now())],
      reply: buildTurnReply({
        outcome: "reply_served",
        intent: classification.intent,
        classifier: classification.classifier,
        classification,
        policy,
        reply:
          "Before I sketch how your savings could be spread, I need your consent and the risk profile you'd like me to use. Please read the statement below, tick the box and choose a profile.",
        hints: [],
        consentRequest: request,
      }),
    };
  },
};

/**
 * A write the customer asked for stops at its card (docs/platform-tools.md,
 * Writes): the accounts it applies to, read from the platform's own data,
 * and a Confirm button. Nothing is sent from here; the press on the card
 * is the consent, and it goes to POST /v1/writes/:id/confirm. No reviewer
 * (owner, 2026-11-27). A failed read fails closed like any tool.
 */
export const offerWrite: ChatTurnStep<Consented, Consented> = {
  id: "offer-write",
  async run(ctx, deps) {
    const classification = ctx.classification;
    if (classification.intent !== "write") return { kind: "continue", ctx };
    if (!classification.write || !deps.writes) {
      throw new TurnError("tool_unavailable", "no platform binding for the write");
    }
    const startedAt = deps.now();
    let offered: Awaited<ReturnType<WriteService["offer"]>>;
    try {
      offered = await deps.writes.offer({
        customerId: ctx.turn.customerId,
        write: classification.write,
        traceId: ctx.turn.traceId,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      });
    } catch (error) {
      throw new TurnError(
        "tool_unavailable",
        `write card for ${classification.write} could not be read`,
        {
          cause: error,
        },
      );
    }
    const toolRecord = stage("tool", "ok", deps.now() - startedAt);
    return {
      kind: "halt",
      reason: "write_offered",
      records: [toolRecord, composeRecord(deps, deps.now())],
      reply: buildTurnReply({
        outcome: "reply_served",
        intent: classification.intent,
        classifier: classification.classifier,
        classification,
        policy: ctx.policy,
        reply: offered.reply,
        hints: offered.kind === "card" ? [] : safeHints(deps.domainPack),
        toolCalled: classification.write,
        ...(offered.kind === "card" ? { writeRequest: offered.card } : {}),
      }),
    };
  },
};

/**
 * Actions that need a reviewer stop here: the turn creates a pending approval
 * and suspends until a person decides. A rule that demands approval without
 * naming the action is a misconfiguration and fails the turn.
 */
export const approvalCheckpoint: ChatTurnStep<Consented, Consented> = {
  id: "approval-checkpoint",
  async run(ctx, deps) {
    const classification = ctx.classification;
    const policyDecision = ctx.policyDecision;
    const policy = ctx.policy;
    if (!policyDecision.requiresReviewerApproval) return { kind: "continue", ctx };

    const { turn } = ctx;
    if (policyDecision.approvalActionType === null) {
      deps.log.error(
        { traceId: turn.traceId, intent: classification.intent },
        "policy requires reviewer approval without approval action type",
      );
      return {
        kind: "halt",
        reason: "policy_misconfiguration",
        reply: {
          kind: "error",
          outcome: {
            outcome: "policy_misconfiguration",
            intent: classification.intent,
            model: classification.classifier,
            toolName: null,
            policy,
            degradationReason: classification.degradationReason,
            classifierUsage: classification.providerUsage,
            errorClass: null,
            writeTrace: false,
          },
          status: 500,
          body: { error: "policy misconfiguration", traceId: turn.traceId },
        },
      };
    }

    const checkpoint = await deps.createPendingApproval({
      customerId: turn.customerId,
      actionType: policyDecision.approvalActionType,
      payload: { message: ctx.message, consent: ctx.consentRecord ?? null },
      // A recorded consent is a new request every time, so its id keys the approval;
      // keying by message text returned an earlier, already-executed approval.
      idempotencyKey: `${ctx.channel.approvalKeyPrefix}:${turn.customerId}:${policyDecision.approvalActionType}:${ctx.consentRecord?.consentId ?? Buffer.from(ctx.message).toString("base64url")}`,
    });
    deps.publish({
      type: "approval_requested",
      customerId: turn.customerId,
      traceId: turn.traceId,
      timestamp: deps.isoNow(),
      message: `Approval requested: ${checkpoint.approvalId}`,
    });

    const composeStartedAt = deps.now();
    const approvalReply = approvalWaitingReply(
      policyDecision.approvalActionType,
      checkpoint.approvalId,
    );
    const outputGuardStartedAt = deps.now();
    const outputCheck = deps.outputGuardCheck(approvalReply);
    const records = [guardrailRecord("output", outputCheck)];
    const outputGuardDurationMs = deps.now() - outputGuardStartedAt;
    if (outputCheck.allowed === false) {
      deps.log.warn(
        { traceId: turn.traceId, reason: outputCheck.reason },
        "blocked at output guardrail",
      );
      publishGuardrailBlock(deps, turn, `Output blocked: ${outputCheck.reason}`);
      records.push(stage("guardrail", "blocked", outputGuardDurationMs));
    }

    // The outcome stays "approval_checkpoint" even when the output guard
    // replaces the wording: the approval was still created.
    records.push(composeRecord(deps, composeStartedAt));
    return {
      kind: "suspend",
      pendingActionId: checkpoint.approvalId,
      records,
      reply: buildTurnReply({
        outcome: "approval_checkpoint",
        intent: classification.intent,
        classifier: classification.classifier,
        classification,
        policy,
        reply: outputCheck.allowed ? approvalReply : safeFallbackReply(),
        hints: safeHints(deps.domainPack),
        // The checkpoint card, not a tool's result: no tool ran.
        toolResult: {
          title: "Approval checkpoint",
          rows: [
            { label: "Status", value: "Reviewer approval required before execution" },
            { label: "Action", value: policyDecision.approvalActionType },
          ],
        },
        errorClass: outputCheck.allowed ? null : outputCheck.reason,
        consent: ctx.consentRecord ?? null,
        extra: { approvalId: checkpoint.approvalId, approvalStatus: checkpoint.status },
      }),
    };
  },
};

/** Runs the one tool the policy allowed; its rows become the evidence for the reply. */
export const runTool: ChatTurnStep<Consented, Tooled> = {
  id: "run-tool",
  async run(ctx, deps) {
    const classification = ctx.classification;
    const startedAt = deps.now();
    // One breaker per record tool: a platform's failing bin-day system must not stop its balance reads.
    const breaker = deps.breakers.get(`tool:${classification.recordTool ?? classification.intent}`);
    if (await breaker.isOpen()) {
      throw new TurnError("tool_unavailable", `tool breaker open for ${classification.intent}`);
    }
    const recordSpec = classification.recordTool
      ? recordTools(deps.domainPack)[classification.recordTool]
      : undefined;
    if (classification.intent === "record" && (!recordSpec || !deps.records)) {
      // The domain names the record but this platform has not bound it: fail closed, never a guess.
      throw new TurnError(
        "tool_unavailable",
        `no platform binding for ${classification.recordTool}`,
      );
    }
    const readRecord = deps.records?.read;
    const read = () =>
      recordSpec && readRecord && classification.recordTool
        ? answerRecord({
            tool: classification.recordTool,
            spec: recordSpec,
            read: readRecord,
            customerId: ctx.turn.customerId,
            classifier: classification.classifier,
            asOf: deps.isoNow(),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
            ...(deps.locale ? { locale: deps.locale } : {}),
          })
        : deps.runAgent(
            ctx.message,
            {
              customerId: ctx.turn.customerId,
              ...(ctx.previousIntent ? { previousIntent: ctx.previousIntent } : {}),
              ...(ctx.previousMessage ? { previousMessage: ctx.previousMessage } : {}),
              ...(ctx.faqSearch ? { faqSearch: ctx.faqSearch } : {}),
              ...(ctx.signal ? { signal: ctx.signal } : {}),
            },
            classification,
          );
    let result: AgentRunResult;
    try {
      result = await read();
    } catch (firstError) {
      /**
       * A tool whose data broke its schema would break the same way again, so
       * it is not retried and the breaker is left alone: it is a data or code
       * fault to alert on, not an outage (design review section 3).
       */
      if (firstError instanceof ToolContractError) {
        throw new TurnError(
          firstError.side === "output" ? "tool_invalid_output" : "internal",
          firstError.message,
          { cause: firstError },
        );
      }
      // Reads are idempotent, so one retry after a short pause is safe (design review section 3).
      await deps.sleep(TOOL_RETRY_BACKOFF_MS, ctx.signal);
      try {
        result = await read();
      } catch (error) {
        await breaker.recordFailure();
        throw new TurnError("tool_unavailable", "tool read failed twice", { cause: error });
      }
    }
    await breaker.recordSuccess();
    /**
     * A tool's answer without its evidence (source, as-of time, version) is
     * not served: nothing could say where its figures came from (roadmap
     * item 2). Only a code fault gets here, so it alerts like a broken output.
     */
    if (result.toolCalled !== null && !result.toolResult?.evidence) {
      throw new TurnError("tool_invalid_output", `${result.toolCalled} result carries no evidence`);
    }
    // Timed here, when the tool returns: the composer is timed by its own step (R3).
    const toolRecord =
      result.toolCalled === null
        ? stage("tool", "skipped", null)
        : stage("tool", "ok", deps.now() - startedAt);
    return { kind: "continue", ctx: { ...ctx, result }, records: [toolRecord] };
  },
};

/**
 * Words the reply. Offline the tool's own reply stands; online, a model words
 * it from the evidence, and any model failure falls back to the offline reply.
 */
export const composeReply: ChatTurnStep<Tooled, Composed> = {
  id: "compose-reply",
  async run(ctx, deps) {
    // The goal joins the evidence here, so the composer and the grounding check read the same facts.
    // Goals on with no feature registered throws rather than dropping the goal's facts;
    // with goals off or no pack given, the registered feature is used as before.
    const goals = deps.domainPack?.features.goals ? goalsFeatureFor(true) : goalsFeature();
    const facts = ctx.goal ? goals?.facts(ctx.goal) : undefined;
    let result = facts ? { ...ctx.result, goalFacts: facts } : ctx.result;
    const records: TurnRecord[] = [];
    const startedAt = deps.now();
    const modelMode: ModelModeSummary = {
      requested: ctx.mode ?? "offline",
      used: "offline",
      model: null,
      fallbackReason: null,
    };
    if (ctx.mode === "online") {
      const configured = deps.configuredModels();
      const allowed =
        configured.length > 0
          ? configured
          : deps.composerIsTestDouble
            ? [...DEFAULT_ONLINE_MODELS, ...Object.keys(MODEL_CATALOGUE)]
            : [];
      const model = ctx.requestedModel ?? allowed[0] ?? "";
      if (allowed.length === 0) {
        modelMode.fallbackReason = "no_api_key";
      } else if (deps.alerts.onlineBlockedBy() !== null) {
        // A quality alert is firing (e.g. too many ungrounded replies): answer offline until it eases.
        modelMode.fallbackReason = "quality_alert";
      } else if (!allowed.includes(model)) {
        modelMode.fallbackReason = "model_not_allowed";
      } else if (!isFreeModel(model) && !ctx.spend.paidAllowed) {
        // The allowance or the monthly ceiling said no: serve the offline reply and say why.
        modelMode.fallbackReason = ctx.spend.reason ?? "paid_model_not_reserved";
      } else if (!isFreeModel(model) && !deps.spendGuard.isPriced(model)) {
        // Spend that cannot be counted cannot be capped.
        modelMode.fallbackReason = "model_not_priced";
      } else if (await deps.breakers.get(`compose:${model}`).isOpen()) {
        // The provider has been failing (or told us to back off): skip it, serve the offline reply.
        modelMode.fallbackReason = "breaker_open";
      } else {
        const breaker = deps.breakers.get(`compose:${model}`);
        const composeCallStartedAt = deps.now();
        let usage: TokenUsage = { tokensIn: null, tokensOut: null };
        const composeCall = {
          purpose: "compose" as const,
          provider: providerOf(model),
          model,
          attempts: 1,
          confidence: null,
        };
        try {
          const composed = await deps.onlineComposer({
            model,
            message: ctx.message,
            history: ctx.history,
            result,
            signal: ctx.signal,
            onUsage: (reported) => {
              usage = reported;
            },
          });
          // A new result, not an edit: the tool's result stays as the tool returned it.
          records.push({
            kind: "llm_call",
            call: {
              ...composeCall,
              status: "ok",
              durationMs: deps.now() - composeCallStartedAt,
              ...usage,
              error: null,
              exchange: {
                prompt: composeMessages(result, ctx.history, ctx.message),
                reply: composed,
              },
            },
          });
          result = { ...result, reply: composed };
          modelMode.used = "online";
          modelMode.model = model;
          await breaker.recordSuccess();
        } catch (composeError) {
          deps.log.warn(
            { traceId: ctx.turn.traceId, err: composeError },
            "online model failed; using offline reply",
          );
          records.push({
            kind: "llm_call",
            call: {
              ...composeCall,
              status: "error",
              durationMs: deps.now() - composeCallStartedAt,
              tokensIn: null,
              tokensOut: null,
              error: composeError instanceof Error ? composeError.message.slice(0, 80) : "failed",
              exchange: { prompt: composeMessages(result, ctx.history, ctx.message), reply: null },
            },
          });
          modelMode.fallbackReason = "online_model_failed";
          if (
            composeError instanceof ProviderError &&
            composeError.providerCode === "insufficient_quota"
          ) {
            /*
             * Retrying cannot help: stop calling, and alert. When the shared
             * table records it, the breaker closes on every copy after
             * QUOTA_BREAKER_SHARED_MS (1 hour); with no database, or if that
             * write failed, this copy keeps it open until it restarts. An
             * operator can close it sooner (docs/runbooks/model-quota-breaker.md).
             */
            await breaker.openUntilReset("insufficient_quota");
            modelMode.fallbackReason = "model_quota_exhausted";
            deps.log.error(
              { traceId: ctx.turn.traceId, model, errorClass: "model_quota_exhausted" },
              "model provider quota exhausted; online mode off for this model until its breaker closes: after 1 hour if the database recorded it, otherwise at the next restart; an operator can reset it sooner",
            );
          } else if (
            composeError instanceof ProviderError &&
            composeError.retryAfterSeconds !== null
          ) {
            await breaker.openFor(composeError.retryAfterSeconds * 1_000);
          } else {
            await breaker.recordFailure();
          }
        }
      }
    }
    records.push(composeRecord(deps, startedAt));
    return {
      kind: "continue",
      ctx: { ...ctx, result, modelMode, offlineReply: ctx.result.reply },
      records,
    };
  },
};

/**
 * The live grounding check (roadmap item 1). A model-written reply whose
 * figures are not all in the evidence is not served: the turn falls back to
 * the reply built from the evidence alone, says why, and the verdict goes to
 * the trace. A check that crashes counts as failed (verifyAll fails closed).
 */
async function checkGrounding(
  ctx: Composed,
  deps: ChatTurnDeps,
): Promise<{ ctx: Composed; records: TurnRecord[] }> {
  if (ctx.modelMode.used !== "online") return { ctx, records: [] };
  const checked = ctx.result.reply;
  const { passed, verdicts } = await verifyAll(LIVE_REPLY_VERIFIERS, checked, ctx.result);
  // Every verdict is a record, a pass as much as a failure: an audit asks why a reply was served too.
  const records = verdicts.map((verdict): TurnRecord => ({
    kind: "verifier",
    verdict,
    reply: checked,
  }));
  if (passed) return { ctx, records };
  const failed = verdicts.find((v) => !v.passed) ?? verdicts[0];
  deps.log.warn(
    {
      traceId: ctx.turn.traceId,
      model: ctx.modelMode.model,
      verifierId: failed?.verifierId,
      category: failed?.category,
      reason: failed?.reason,
    },
    "model reply not grounded in the evidence; serving the offline reply",
  );
  deps.publish({
    type: "guardrail_blocked",
    customerId: ctx.turn.customerId,
    traceId: ctx.turn.traceId,
    timestamp: deps.isoNow(),
    message: `Model reply not grounded: ${failed?.reason ?? "check failed"}`,
  });
  return {
    records,
    ctx: {
      ...ctx,
      result: { ...ctx.result, reply: ctx.offlineReply },
      modelMode: {
        ...ctx.modelMode,
        used: "offline",
        fallbackReason: "reply_not_grounded",
        ...(failed
          ? {
              verdict: {
                verifierId: failed.verifierId,
                category: failed.category,
                reason: failed.reason,
              },
            }
          : {}),
      },
    },
  };
}

const LOOKUP_REPLIES = new Set(["balance", "coverage", "products", "faq"]);

/**
 * "Asked for a value, got none" (owner review 2026-11-06): recorded on every
 * served lookup reply, offline or online, so a partially answered turn shows
 * in the trace and in evals. It changes nothing the customer sees; how a
 * partial answer should be worded to the customer is the owner's decision.
 * A clarifying question and a refusal are not answers, so they are skipped.
 */
function completenessRecords(message: string, ctx: Composed): TurnRecord[] {
  const { result } = ctx;
  if (!LOOKUP_REPLIES.has(result.intent)) return [];
  if (result.hints?.some((hint) => hint.id.startsWith("hint-clarify-"))) return [];
  return [{ kind: "verifier", verdict: answerCompleteness(message, result), reply: result.reply }];
}

/** The last check before the customer sees the reply; a blocked reply is replaced by the safe one. */
export const verifyOutput: ChatTurnStep<Composed, Composed> = {
  id: "verify-output",
  async run(ctx, deps) {
    const classification = ctx.classification;
    const policy = ctx.policy;
    const result = ctx.result;
    const startedAt = deps.now();
    const outputCheck = deps.outputGuardCheck(result.reply);
    const verdict = guardrailRecord("output", outputCheck);
    const durationMs = deps.now() - startedAt;
    if (outputCheck.allowed) {
      const grounding = await checkGrounding(ctx, deps);
      return {
        kind: "continue",
        ctx: grounding.ctx,
        records: [
          verdict,
          ...grounding.records,
          ...completenessRecords(ctx.message, grounding.ctx),
        ],
      };
    }

    const { turn } = ctx;
    deps.log.warn(
      { traceId: turn.traceId, reason: outputCheck.reason },
      "blocked at output guardrail",
    );
    publishGuardrailBlock(deps, turn, `Output blocked: ${outputCheck.reason}`);
    return {
      kind: "halt",
      reason: "output_blocked",
      records: [verdict, stage("guardrail", "blocked", durationMs)],
      reply: buildTurnReply({
        outcome: "output_blocked",
        intent: result.intent,
        classifier: result.classifier,
        classification,
        policy,
        reply: safeFallbackReply(),
        hints: result.hints,
        toolCalled: result.toolCalled,
        toolResult: result.toolResult,
        explain: true,
        errorClass: outputCheck.reason,
      }),
    };
  },
};

/** Sends the checked reply; always the last step, so a turn that gets here always ends here. */
export const serveReply: ChatTurnStep<Composed, Composed> = {
  id: "serve-reply",
  async run(ctx, deps) {
    const classification = ctx.classification;
    const policy = ctx.policy;
    const result = ctx.result;
    const modelMode = ctx.modelMode;
    const { turn } = ctx;
    deps.publish({
      type: "assistant_reply",
      customerId: turn.customerId,
      traceId: turn.traceId,
      timestamp: deps.isoNow(),
      message: result.reply,
    });
    return {
      kind: "halt",
      reason: "reply_served",
      reply: buildTurnReply({
        outcome: "reply_served",
        intent: result.intent,
        classifier: result.classifier,
        classification,
        policy,
        reply: result.reply,
        hints: result.hints,
        toolCalled: result.toolCalled,
        toolResult: result.toolResult,
        explain: true,
        modelMode,
        onPersisted: () => {
          deps.log.info(
            {
              traceId: turn.traceId,
              customerId: turn.customerId,
              intent: result.intent,
              toolCalled: result.toolCalled,
              classifier: result.classifier,
            },
            "chat turn served",
          );
        },
      }),
    };
  },
};

/**
 * A turn, in order. Every path ends in a step that halts or suspends with the
 * turn's reply. Built with .andThen(...), so the order is checked by the compiler.
 */
export const TURN_STEPS = pipeline<TurnBase, ChatTurnDeps, TurnReply, TurnRecord>()
  .andThen(screenInput)
  .andThen(checkSpend)
  .andThen(classifyIntent)
  .andThen(checkPolicy)
  .andThen(requireConsent)
  .andThen(offerWrite)
  .andThen(approvalCheckpoint)
  .andThen(runTool)
  .andThen(composeReply)
  .andThen(verifyOutput)
  .andThen(serveReply)
  .steps();

export function newTurnContext(input: {
  turn: Turn;
  channel: TurnChannel;
  message: string;
  mode?: "offline" | "online";
  requestedModel?: string;
  history?: HistoryMessage[];
  signal?: AbortSignal;
}): ChatTurnContext {
  return {
    turn: input.turn,
    signal: input.signal,
    channel: input.channel,
    message: input.message,
    mode: input.mode,
    requestedModel: input.requestedModel,
    history: input.history ?? [],
  };
}

/** The policy recorded for a turn that failed before (or while) a decision was made: deny. */
const FAILED_TURN_POLICY: PolicySummary = {
  riskTier: "high",
  actionClass: "sensitive",
  requiresReviewerApproval: false,
  decision: "deny",
};

/**
 * A step threw or returned something malformed: the turn fails closed
 * (design review section 2). The customer gets the catalogue's wording, never
 * the internal message; the audit log gets a turn_failed row; the live feed
 * gets a turn_failed event; operators get the real cause in the server log.
 */
export function failedTurnReply(
  ctx: ChatTurnContext,
  stepId: string,
  error: unknown,
  deps: ChatTurnDeps,
): TurnReply {
  const errorClass = errorClassOf(error);
  const spec = ERROR_CATALOGUE[errorClass];
  const { turn } = ctx;
  deps.log.error(
    { traceId: turn.traceId, stepId, errorClass, err: error },
    "turn failed; failing closed",
  );
  deps.publish({
    type: "turn_failed",
    customerId: turn.customerId,
    traceId: turn.traceId,
    timestamp: deps.isoNow(),
    message: `Turn failed at ${stepId} (${errorClass})`,
  });
  return {
    kind: "error",
    outcome: {
      outcome: spec.auditOutcome ?? "turn_failed",
      intent: ctx.classification?.intent ?? "unknown",
      model: ctx.classification?.classifier ?? null,
      toolName: ctx.result?.toolCalled ?? null,
      policy: ctx.policy ?? FAILED_TURN_POLICY,
      degradationReason: ctx.classification?.degradationReason ?? null,
      classifierUsage: ctx.classification?.providerUsage ?? null,
      errorClass,
    },
    status: spec.httpStatus,
    body: errorReplyBody(error, turn.traceId),
  };
}

/** Draft deadline for a whole turn (design review owner decision 4). */
export const DEFAULT_TURN_DEADLINE_MS = 20_000;

/**
 * The longest a turn waits for its trace to be written, queue wait included
 * (E11, doc 19 section 4, item 15). The turn deadline covers only the turn's
 * pipeline; the trace write comes after it (persistTurnOutcomeWithPolicy in
 * routes/turn-outcome.ts) and waits its place in the trace service's
 * one-at-a-time queue. With a database that hangs, each queued write can take
 * the database's own limits (up to 6 s each), and they add up, so before this
 * limit turns got no reply at all.
 *
 * Why 3 s: the web app's chat limit (DEFAULT_UPSTREAM_TIMEOUT_MS, 25 s, in
 * apps/web/app/api/chat/route.ts) allows 5 s after the turn deadline. 3 s of
 * that is for the trace write, leaving 2 s for the policy audit append and
 * sending the reply, so even a turn that used its whole deadline answers
 * before the web app gives up. A healthy write takes a few milliseconds, and
 * a whole turn's p95 at 50 parallel connections, queue waits included, was
 * under 0.2 s (doc 19, section 2.3), so 3 s is only reached when the database
 * is in trouble. It also matches the database pool's 3 s limit for getting a
 * connection. Checked by routes/turn-outcome.test.ts.
 */
export const TURN_TRACE_WAIT_LIMIT_MS = 3_000;

/**
 * The time after the request arrived (Fastify's own clock, which starts
 * before any sign-in check or read) by which a turn's trace must be written:
 * the turn deadline plus the trace wait, 23 s. Reads before the deadline
 * starts (the platform key, the customer's goal, the conversation, a public
 * API receipt) can each take the database pool's 3 s, so a fixed 3 s wait
 * after the pipeline alone could still end past 25 s (the fault run of doc 19,
 * item 15, saw that). It is also the longest normal request for the graceful
 * stop (LONGEST_REQUEST_MS in shared/graceful-stop.ts).
 */
export const TURN_TRACE_WRITTEN_BY_MS = DEFAULT_TURN_DEADLINE_MS + TURN_TRACE_WAIT_LIMIT_MS;

/**
 * One deadline for the whole turn (design review section 3). Its signal goes
 * to the runner and to every port that waits on the network, so retries and
 * slow dependencies cannot add up past it; when it passes, the turn fails as
 * turn_deadline. Always call `clear` when the turn ends.
 */
export function startTurnDeadline(ms: number): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new TurnError("turn_deadline", `turn deadline of ${ms} ms passed`)),
    ms,
  );
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

/** Breaker settings for one process: shared by every turn, so a failing provider is skipped for all. */
export function breakersFromEnv(env: NodeJS.ProcessEnv = process.env): {
  failureThreshold: number;
  resetMs: number;
} {
  return {
    failureThreshold: Number(env.EUNOMIA_BREAKER_FAILURE_THRESHOLD) || 3,
    resetMs: Number(env.EUNOMIA_BREAKER_RESET_MS) || 30_000,
  };
}
