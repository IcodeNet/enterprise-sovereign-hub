import { defaultFaqSource, turnFaq } from "../knowledge/corpus-faq.js";
import type { GoalReader } from "../domain/goals-feature.js";
import { noAlerts, type AlertGuard } from "../alerts/alert-guard.js";
import { memoryHandoffChannel, type HandoffChannel } from "../care/handoff.js";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Intent } from "../agent/intent-classifier.js";
import { evaluateIntentPolicy, type IntentPolicyDecision } from "../agent/action-policy.js";
import type { ApprovalService } from "../approval/service.js";
import { composeOutputGuard, type GuardrailResult } from "../guardrails/guardrails.js";
import type { PolicyAuditRecord } from "../policy-audit/contracts.js";
import type { PolicyAuditService } from "../policy-audit/service.js";
import { isDatabaseUnavailableError } from "../shared/database-unavailable.js";
import { isSha256Hex } from "../shared/hash.js";
import type { TraceService } from "../trace/service.js";
import {
  AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS,
  persistTurnOutcomeWithPolicy,
  requestArrivedAt,
} from "./turn-outcome.js";
import { breakersFromEnv, newTurnContext, type ChatTurnDeps, type TurnReply } from "./chat-turn.js";
import { BreakerRegistry, type DependencyBreakers } from "../shared/circuit-breaker.js";
import { runTurn, sharedTurnPorts } from "./turn-runner.js";
import { noopTurnTelemetry, type TurnTelemetry } from "../trace/turn-telemetry.js";
import { unguardedSpend, type SpendGuard } from "../spend/spend-guard.js";
import { checkRateLimit, type RateLimiter } from "../shared/rate-limit.js";
import { turnRecordRef } from "../shared/turn-facts.js";
import { MemoryInboundReplayGuard, type InboundReplayGuard } from "./inbound-replay.js";

const InboundBody = z.object({
  customerId: z.string().min(1).max(128),
  message: z.string().min(1).max(2000),
  externalMessageId: z.string().min(1).max(256),
});

const InboundParams = z.object({
  channel: z.enum(["telegram", "email"]),
});

const DEFAULT_ALLOWED_CHANNEL_IDS = "telegram-bot-1,email-gateway-1";
const DEFAULT_INBOUND_CHANNEL_CUSTOMERS_JSON =
  '{"telegram-bot-1":["customer-001"],"email-gateway-1":["customer-001"]}';
const DEFAULT_MAX_SIGNATURE_AGE_SECONDS = 300;
const MIN_SIGNATURE_AGE_SECONDS = 30;
const MAX_SIGNATURE_AGE_SECONDS = 900;

export interface InboundRouteConfig {
  channelSecret?: string;
  allowedChannelIdsCsv?: string;
  channelCustomersJson?: string;
  maxSignatureAgeSeconds?: number;
}

export interface InboundRouteDeps {
  approvalService: ApprovalService;
  traceService: TraceService;
  policyAuditService: PolicyAuditService;
  strictAuditOutcomes: Set<PolicyAuditRecord["outcome"]>;
  policyEvaluator?: (intent: Intent) => IntentPolicyDecision;
  /** The deployment's extra output check, the same one the web chat uses. */
  outputGuardCheck?: (reply: string) => GuardrailResult;
  /** Test seam: replace chosen turn ports. */
  turnDepsOverride?: Partial<ChatTurnDeps>;
  turnDeadlineMs?: number;
  rateLimiter?: RateLimiter;
  /** Where turn spans go; nothing is traced when absent. */
  turnTelemetry?: TurnTelemetry;
  /** Denial-of-wallet guard; the server always passes one (unguarded only in route tests). */
  spendGuard?: SpendGuard;
  /** The same handoff channel the web chat uses (roadmap 13). */
  handoff?: HandoffChannel;
  /** The customer's saved goals, read once per turn as on web chat (owner decisions 2026-11-04). */
  goals?: GoalReader;
  /** Langfuse alerts that pause live models; none in route tests. */
  alertGuard?: AlertGuard;
  /**
   * Where seen message ids are kept. The server passes the PostgreSQL one
   * whenever it has a database, so every API copy refuses the same replays;
   * without one, a list in this process's memory.
   */
  replayGuard?: InboundReplayGuard;
  /**
   * The model and tool circuit breakers. The server passes one set for every
   * channel, kept in PostgreSQL whenever it has a database so every API copy
   * obeys a breaker any copy opened; without one (and in route tests), a
   * fresh set in this process's memory.
   */
  breakers?: DependencyBreakers;
}

function allowedChannelIds(raw: string | undefined): Set<string> {
  const source = raw ?? DEFAULT_ALLOWED_CHANNEL_IDS;
  return new Set(
    source
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
}

function allowedChannelCustomers(raw: string | undefined): Map<string, Set<string>> | null {
  const source = raw ?? DEFAULT_INBOUND_CHANNEL_CUSTOMERS_JSON;

  try {
    const parsed = JSON.parse(source) as Record<string, unknown>;
    const bindings = new Map<string, Set<string>>();

    for (const [channelId, value] of Object.entries(parsed)) {
      if (!Array.isArray(value)) {
        return null;
      }

      const customers = value.map((entry) => String(entry).trim()).filter(Boolean);
      if (customers.length === 0) {
        return null;
      }

      bindings.set(channelId.trim(), new Set(customers));
    }

    return bindings;
  } catch {
    return null;
  }
}

function channelCanServeCustomer(
  bindings: Map<string, Set<string>>,
  channelId: string,
  customerId: string,
): boolean {
  const allowedCustomers = bindings.get(channelId);
  return allowedCustomers !== undefined && allowedCustomers.has(customerId);
}

function readInboundSecret(value: string | undefined): string | null {
  const secret = value?.trim();
  return secret === undefined || secret === "" ? null : secret;
}

function expectedSignature(
  channel: "telegram" | "email",
  channelId: string,
  customerId: string,
  message: string,
  secret: string,
  externalMessageId: string,
  timestampSeconds: number,
): string {
  const payload = [
    ["channel", channel],
    ["channelId", channelId],
    ["customerId", customerId],
    ["message", message],
    ["externalMessageId", externalMessageId],
    ["timestamp", String(timestampSeconds)],
  ]
    .map(([name, value]) => `${name}:${Buffer.byteLength(value, "utf8")}:${value}`)
    .join("|");
  return createHmac("sha256", secret).update(payload).digest("hex");
}

function signaturesMatch(signature: string, expected: string): boolean {
  if (isSha256Hex(signature) === false || isSha256Hex(expected) === false) {
    return false;
  }

  const signatureBuffer = Buffer.from(signature.toLowerCase(), "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");
  return (
    signatureBuffer.length === expectedBuffer.length &&
    timingSafeEqual(signatureBuffer, expectedBuffer)
  );
}

function maxSignatureAgeSeconds(value: number | undefined): number {
  const parsed = value ?? DEFAULT_MAX_SIGNATURE_AGE_SECONDS;
  return Number.isFinite(parsed) &&
    parsed >= MIN_SIGNATURE_AGE_SECONDS &&
    parsed <= MAX_SIGNATURE_AGE_SECONDS
    ? parsed
    : DEFAULT_MAX_SIGNATURE_AGE_SECONDS;
}

function parseTimestampSeconds(value: string): number | null {
  if (!/^\d{10}$/.test(value)) {
    return null;
  }

  const timestampSeconds = Number.parseInt(value, 10);
  return Number.isFinite(timestampSeconds) ? timestampSeconds : null;
}

function isFreshTimestamp(timestampSeconds: number, nowMs: number, maxAgeSeconds: number): boolean {
  const timestampMs = timestampSeconds * 1000;
  const ageMs = nowMs - timestampMs;
  return ageMs >= 0 && ageMs <= maxAgeSeconds * 1000;
}

export function registerInboundRoutes(
  app: FastifyInstance,
  deps: InboundRouteDeps,
  config: InboundRouteConfig = {},
): void {
  const outputGuardCheck = composeOutputGuard(deps.outputGuardCheck);
  const replayGuard = deps.replayGuard ?? new MemoryInboundReplayGuard();
  const turnBreakers = deps.breakers ?? new BreakerRegistry(breakersFromEnv());
  const turnDeps = (log: ChatTurnDeps["log"]): ChatTurnDeps => ({
    ...sharedTurnPorts(),
    evaluateIntentPolicy: deps.policyEvaluator ?? evaluateIntentPolicy,
    createPendingApproval: (input) => deps.approvalService.createPending(input),
    outputGuardCheck,
    // Inbound channels have no live-model mode: the offline reply is always used.
    onlineComposer: async () => {
      throw new Error("online compose is not available on inbound channels");
    },
    configuredModels: () => [],
    composerIsTestDouble: false,
    log,
    breakers: turnBreakers,
    spendGuard: deps.spendGuard ?? unguardedSpend,
    alerts: deps.alertGuard ?? noAlerts,
    handoff: deps.handoff ?? memoryHandoffChannel(),
    ...deps.turnDepsOverride,
  });

  const inboundSecret = readInboundSecret(
    config.channelSecret ?? process.env.EUNOMIA_CHANNEL_SECRET,
  );
  const inboundBindings = allowedChannelCustomers(
    config.channelCustomersJson ?? process.env.EUNOMIA_INBOUND_CHANNEL_CUSTOMERS_JSON,
  );
  const inboundAllowedChannelIds = allowedChannelIds(
    config.allowedChannelIdsCsv ?? process.env.EUNOMIA_ALLOWED_CHANNEL_IDS,
  );
  const inboundMaxSignatureAgeSeconds = maxSignatureAgeSeconds(
    config.maxSignatureAgeSeconds ??
      Number.parseInt(
        process.env.EUNOMIA_INBOUND_MAX_SIGNATURE_AGE_SECONDS ??
          String(DEFAULT_MAX_SIGNATURE_AGE_SECONDS),
        10,
      ),
  );

  app.post("/v1/inbound/:channel", async (request, reply) => {
    const params = InboundParams.safeParse(request.params);
    const body = InboundBody.safeParse(request.body);
    if (params.success === false || body.success === false) {
      return reply.status(400).send({ error: "invalid request" });
    }

    const secret = inboundSecret;
    if (secret === null) {
      request.log.error("Missing EUNOMIA_CHANNEL_SECRET for inbound channel auth");
      return reply.status(503).send({ error: "inbound channel auth not configured" });
    }

    const bindings = inboundBindings;
    if (bindings === null) {
      request.log.error("Invalid EUNOMIA_INBOUND_CHANNEL_CUSTOMERS_JSON config");
      return reply.status(503).send({ error: "inbound channel auth not configured" });
    }

    const channelId = String(request.headers["channel-id"] ?? "").trim();
    const signature = String(request.headers["channel-signature"] ?? "").trim();
    const timestampHeader = String(request.headers["channel-timestamp"] ?? "").trim();
    if (channelId === "" || signature === "" || timestampHeader === "") {
      return reply.status(401).send({ error: "missing channel auth headers" });
    }

    if (inboundAllowedChannelIds.has(channelId) === false) {
      return reply.status(403).send({ error: "channel id not allowed" });
    }

    if (channelCanServeCustomer(bindings, channelId, body.data.customerId) === false) {
      return reply.status(403).send({ error: "channel not allowed for customer" });
    }

    const timestampSeconds = parseTimestampSeconds(timestampHeader);
    if (timestampSeconds === null) {
      return reply.status(401).send({ error: "invalid timestamp" });
    }

    const maxAgeSeconds = inboundMaxSignatureAgeSeconds;
    const nowMs = Date.now();
    if (isFreshTimestamp(timestampSeconds, nowMs, maxAgeSeconds) === false) {
      return reply.status(401).send({ error: "stale signature" });
    }

    const expected = expectedSignature(
      params.data.channel,
      channelId,
      body.data.customerId,
      body.data.message,
      secret,
      body.data.externalMessageId,
      timestampSeconds,
    );
    if (signaturesMatch(signature, expected) === false) {
      return reply.status(401).send({ error: "invalid signature" });
    }

    const traceId = randomUUID();
    const replayKey = `${params.data.channel}:${channelId}:${body.data.customerId}:${body.data.externalMessageId}`;
    // A message id is kept as long as its signature would pass the freshness check.
    let firstSeen: boolean;
    try {
      firstSeen = await replayGuard.claim(replayKey, nowMs, maxAgeSeconds * 1000);
    } catch (error: unknown) {
      /*
       * Fail closed: without an answer from the store the server cannot tell
       * a replay from a new message, so the message is not run. When the
       * database cannot be reached (isDatabaseUnavailableError, doc 19 item
       * 4), nothing has been done yet, so the same 503 and Retry-After as a
       * turn whose trace could not be written invite a safe retry. Any other
       * store error (a bug, a broken table) is not fixed by a retry: it is
       * thrown and answered as the generic 500, and the generic error handler
       * logs it, so it is not logged here as well (once per failure). The
       * message id was not kept, so a retry runs once the fault is fixed.
       */
      if (!isDatabaseUnavailableError(error)) {
        throw error;
      }
      request.log.error({ traceId, err: error }, "inbound replay check unavailable; not run");
      return reply
        .status(503)
        .header("retry-after", String(AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS))
        .send({ error: "replay check unavailable", traceId });
    }
    if (firstSeen === false) {
      return reply.status(409).send({ error: "duplicate external message" });
    }

    const turnStartedAt = Date.now();
    const customerId = body.data.customerId;
    const auditUnavailable = () =>
      reply
        .status(503)
        .header("retry-after", String(AUDIT_UNAVAILABLE_RETRY_AFTER_SECONDS))
        .send({ error: "audit persistence unavailable", traceId });

    // The same per-customer limit as web chat.
    const limit = await checkRateLimit(deps.rateLimiter, customerId, traceId, request.log);
    if (limit.kind === "failed") {
      // Nothing was run: forget the message id so the retry the 503 invites is accepted (as below).
      replayGuard
        .forget(replayKey)
        .catch((error: unknown) =>
          request.log.error({ traceId, err: error }, "inbound message id could not be forgotten"),
        );
    }
    if (limit.kind !== "allowed") {
      return reply.status(limit.status).headers(limit.headers).send(limit.body);
    }
    // Inbound classifier model calls are counted under the channel, one allowance per channel.
    const turn = {
      traceId,
      customerId,
      startedAt: turnStartedAt,
      principalId: `inbound:${params.data.channel}`,
    };
    const channel = params.data.channel;
    // The goal is context, not a precondition: unreadable, the turn goes on without it.
    const goal = deps.goals
      ? await deps.goals.current(customerId).catch((error: unknown) => {
          request.log.warn({ traceId, err: error }, "goal could not be read; turn runs without it");
          return null;
        })
      : null;
    const ctx = newTurnContext({
      turn,
      channel: {
        receivedMessage: `[${channel}] inbound message accepted`,
        approvalKeyPrefix: `inbound:${channel}`,
        liveModels: "configured",
      },
      message: body.data.message,
    });
    ctx.goal = goal;
    const { search: faqSearch } = await turnFaq(defaultFaqSource(), (error) =>
      request.log.error({ err: error, alert: true }, "FAQ corpus unavailable; not used"),
    );
    if (faqSearch) ctx.faqSearch = faqSearch;
    const stepDeps = turnDeps(request.log);
    const turnTelemetry = deps.turnTelemetry ?? noopTurnTelemetry;
    const traceStart = {
      traceId,
      // One inbound conversation per customer and channel until the channel sends its own thread id.
      sessionId: `inbound:${channel}:${customerId}`,
      customerId,
      channel: "inbound" as const,
      input: [{ role: "user" as const, content: body.data.message }],
      goal: turnRecordRef(goal),
    };
    const turnReply = await turnTelemetry.inTurn(traceStart, async (root) => {
      const { turnReply: endReply } = await runTurn({
        ctx,
        deps: stepDeps,
        telemetry: turnTelemetry,
        root,
        log: request.log,
        ...(deps.turnDeadlineMs === undefined ? {} : { deadlineMs: deps.turnDeadlineMs }),
      });
      return endReply;
    });
    const outcome = turnReply.outcome;
    const persisted = await persistTurnOutcomeWithPolicy({
      app,
      requestArrivedAt: requestArrivedAt(reply),
      traceService: deps.traceService,
      policyAuditService: deps.policyAuditService,
      strictAuditOutcomes: deps.strictAuditOutcomes,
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
      consent: outcome.consent ?? null,
      goal: turnRecordRef(goal),
    });
    if (persisted === false) {
      /*
       * Forget the message id, so the retry that the 503's Retry-After invites
       * is accepted: this turn wrote no policy audit record and sent no reply,
       * so running it again is what the sender asks for (as a web chat retry
       * after a 503 runs again; an approval it asked for is keyed by the
       * message, so a retry finds the same one). Not awaited, so a hanging
       * database cannot hold the reply; if the delete fails, a retry is
       * refused as a duplicate until the id runs out with its signature.
       */
      replayGuard
        .forget(replayKey)
        .catch((error: unknown) =>
          request.log.error({ traceId, err: error }, "inbound message id could not be forgotten"),
        );
      return auditUnavailable();
    }
    if (turnReply.kind === "error") {
      return reply.status(turnReply.status).send(turnReply.body);
    }
    turnReply.onPersisted?.();
    return reply.send(inboundResponse(turnReply, { traceId, channel, customerId }));
  });
}

/**
 * The inbound channel's response layout. The decisions come from the shared
 * turn steps; this only shapes them for a bot, with the same fields on every
 * outcome.
 */
function inboundResponse(
  turnReply: Extract<TurnReply, { kind: "finalize" }>,
  base: { traceId: string; channel: string; customerId: string },
) {
  const { outcome, response } = turnReply;
  const blocked =
    outcome.outcome === "approval_checkpoint"
      ? outcome.errorClass !== null && outcome.errorClass !== undefined
      : outcome.outcome !== "reply_served";
  return {
    ...base,
    reply: response.reply,
    blocked,
    outcome: outcome.outcome,
    intent: response.intent,
    toolCalled: response.toolCalled,
    policy: response.policy,
    hints: response.hints,
    ...turnReply.extra,
  };
}
