import { ApiPresenceHolder } from "./shared/postgres-api-presence.js";
import {
  claimDatabaseAtStart,
  type ClaimAtStartOptions,
  InstallationCheckStoppedError,
  InstallationMismatchError,
} from "./shared/installation-record.js";
import {
  FileHandoffChannel,
  memoryHandoffChannel,
  type HandoffChannel,
  type HandoffRequest,
} from "./care/handoff.js";
import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import cors from "@fastify/cors";
import { pathToFileURL } from "node:url";
import { registerChatRoutes } from "./routes/chat.js";
import { registerAlertRoutes } from "./routes/alerts.js";
import type { LabelFileStore } from "./dev/labels.js";
import { registerProfileRoutes } from "./routes/profiles.js";
import { devToolsEnabled } from "./shared/dev-tools.js";
import { guardRouteSignIn } from "./auth/open-routes.js";
import { guardRouteRoles } from "./auth/role-routes.js";
import { DependencyProbes, httpProbe } from "./shared/dependency-probes.js";
import { getAvailableProducts } from "@eunomia/tools";
import { alertActionsFromEnv, LangfuseAlertGuard, type AlertGuard } from "./alerts/alert-guard.js";
import { registerApprovalRoutes } from "./routes/approval.js";
import { registerWriteRoutes } from "./routes/writes.js";
import { realtimeEventBus } from "./realtime/event-bus.js";
import { WriteService } from "./writes/service.js";
import { JsonWriteRepository, type WriteRepository } from "./writes/store.js";
import { PostgresWriteRepository } from "./writes/postgres-write-repository.js";
import {
  installationToolBindings,
  type platformDataReads,
  type WriteSink,
} from "./platform/tool-bindings.js";
import type { SavingsSourceFor } from "./approval/executors.js";
import { registerRealtimeRoutes } from "./routes/realtime.js";
import type { LiveStreamLimits } from "./realtime/live-stream.js";
import {
  registerInboundRoutes,
  type InboundRouteConfig,
  type InboundRouteDeps,
} from "./routes/inbound.js";
import {
  MemoryInboundReplayGuard,
  PostgresInboundReplayGuard,
  type InboundReplayGuard,
} from "./routes/inbound-replay.js";
import {
  MemoryIdempotentReplies,
  PostgresIdempotentReplies,
  type IdempotentReplyStore,
} from "./shared/idempotent-replies.js";
import { registerTraceRoutes } from "./routes/trace.js";
import { registerPublicApiRoutes, type PublicApiDeps } from "./routes/public-api.js";
import { publicErrorFromCatalogue } from "./platform/errors.js";
import { PostgresPlatformKeyStore } from "./platform/postgres-keys.js";
import { PostgresPublicConversationStore } from "./platform/postgres-conversations.js";
import { PostgresCustomerGrantStore } from "./platform/postgres-customer-grants.js";
import type { GuardrailResult } from "./guardrails/guardrails.js";
import type { Intent } from "./agent/intent-classifier.js";
import type { IntentPolicyDecision } from "./agent/action-policy.js";
import { ApprovalService, type ApprovalLog } from "./approval/service.js";
import {
  STUCK_EXECUTING_CHECK_EVERY_MS,
  warnAboutStuckExecuting,
} from "./approval/stuck-executing.js";
import {
  assertExecutorsCover,
  defaultApprovalExecutors,
  type ApprovalExecutors,
} from "./approval/executors.js";
import { FileApprovalStore, JsonApprovalRepository } from "./approval/store.js";
import { ChallengeService } from "./challenge/service.js";
import { FileChallengeStore } from "./challenge/store.js";
import { registerChallengeRoutes } from "./routes/challenge.js";
import { LangfuseReviewQueues, type ReviewQueues } from "./review/review-queues.js";
import { ReviewOutbox, type OutboxEntry } from "./review/review-outbox.js";
import { FeedbackService, type FeedbackRecord } from "./review/feedback.js";
import { PostgresHandoffChannel } from "./care/postgres-handoff-channel.js";
import { PostgresFeedbackStore } from "./review/postgres-feedback-store.js";
import { PostgresOutboxRepository } from "./review/postgres-outbox-repository.js";
import { PostgresTraceRepository } from "./trace/postgres-trace-repository.js";
import type { TraceRepository } from "./trace/store.js";
import { PostgresApprovalRepository } from "./approval/postgres-approval-repository.js";
import type { ApprovalRepository } from "./approval/store.js";
import { PostgresChallengeRepository } from "./challenge/postgres-challenge-repository.js";
import type { ChallengeRepository } from "./challenge/store.js";
import { PostgresPolicyAuditStore } from "./policy-audit/postgres-policy-audit-store.js";
import type { PolicyAuditStore } from "./policy-audit/contracts.js";
import { PostgresSpendLedger } from "./spend/postgres-spend-ledger.js";
import {
  JsonConversationStore,
  type Conversation,
  type ConversationStore,
} from "./conversation/store.js";
import { registerFeedbackRoutes } from "./routes/feedback.js";
import { registerDevCustomerRecordRoutes } from "./routes/dev-customer-record.js";
import { registerDevExperimentRoutes } from "./routes/dev-experiments.js";
import { registerDevRowRoutes } from "./routes/dev-rows.js";
import { registerDevErrorAnalysisRoutes } from "./routes/dev-error-analysis.js";
import { registerInstallationRoutes } from "./routes/installation.js";
import { registerDevInstallationRoutes } from "./routes/dev-installation.js";
import { collectPlatformKeyRoutes, registerDevPolicyRoutes } from "./routes/dev-policy.js";
import { registerDevSettingsRoutes } from "./routes/dev-settings.js";
import { registerDevPartnersRoutes } from "./routes/dev-partners.js";
import { registerDevReviewQueueRoutes } from "./routes/dev-review-queue.js";
import { releaseFromEnv } from "./admin/settings-view.js";
import { publicKeyLimitPerMinute } from "./platform/authenticate.js";
import {
  assertInstallationPack,
  domainFloor,
  domainPack,
  installationRouterErrors,
  installationSettings,
} from "./domain/domain-pack.js";
import { installationRouter, ROUTER_ADAPTERS } from "./agent/intent-router.js";
import { registerDevLabelRoutes } from "./routes/dev-labels.js";
import { registerDevQuestionRoutes } from "./routes/dev-questions.js";
import { authenticateRequest } from "./auth/auth.js";
import {
  goalsFeature,
  NO_GOALS_FEATURE,
  type GoalReader,
  type OpenGoals,
} from "./domain/goals-feature.js";
import pg from "pg";
import { PostgresConversationStore } from "./conversation/postgres-conversation-store.js";
import { FileJsonRecordStore } from "./shared/file-json-record-store.js";
import { TraceService } from "./trace/service.js";
import { LangfuseSink, langfuseConfigFromEnv, type TraceSink } from "./trace/langfuse-sink.js";
import { createLangfuseTelemetry, tracingEnvironmentFromEnv } from "./trace/langfuse-telemetry.js";
import { noopTurnTelemetry, type TurnTelemetry } from "./trace/turn-telemetry.js";
import type { SpendGuard } from "./spend/spend-guard.js";
import {
  DEFAULT_SPEND_LEDGER_PATH,
  monthlyCeilingFromEnv,
  spendGuardFromEnv,
} from "./spend/spend-config.js";
import { unguardedSpend } from "./spend/spend-guard.js";
import { FileTraceStore } from "./trace/store.js";
import { withLogRedaction } from "./trace/log-redaction.js";
import { PolicyAuditService } from "./policy-audit/service.js";
import { JsonlPolicyAuditStore } from "./policy-audit/store.js";
import type { PolicyAuditRecord } from "./policy-audit/contracts.js";
import type { OnlineComposer } from "./agent/online-composer.js";
import { POLICY_AUDIT_OUTCOMES, POLICY_AUDIT_STRICT_POLICY } from "./policy-audit/strict-policy.js";
import { breakersFromEnv, type ChatTurnDeps } from "./routes/chat-turn.js";
import { SharedBreakers, type DependencyBreakers } from "./shared/circuit-breaker.js";
import { ERROR_CATALOGUE, errorReplyBody, TurnError } from "./errors/catalogue.js";
import {
  CustomerRateLimiter,
  PostgresRateLimiter,
  rateLimitFromEnv,
  type RateLimitConfig,
  type RateLimiter,
  type RateLimitScope,
} from "./shared/rate-limit.js";
import { maintenanceResponse, readMaintenance } from "./shared/maintenance.js";
import {
  closeConnectionsWhileStopping,
  type GracefulStopOptions,
  stopGracefullyOnSignals,
} from "./shared/graceful-stop.js";
import { watchPoolErrors } from "./shared/pg-pool-errors.js";
import { readiness } from "./shared/readiness.js";

const DEFAULT_APPROVAL_STORE_PATH = "./data/approvals.json";
const DEFAULT_CHALLENGE_STORE_PATH = "./data/challenges.json";
const DEFAULT_REVIEW_OUTBOX_PATH = "./data/review-outbox.json";
const DEFAULT_FEEDBACK_STORE_PATH = "./data/feedback.json";
const DEFAULT_CONVERSATION_STORE_PATH = "./data/conversations.json";
const DEFAULT_HANDOFF_STORE_PATH = "./data/handoffs.json";
const DEFAULT_WRITE_STORE_PATH = "./data/writes.json";
/** How often waiting review-queue entries are tried again. */
const REVIEW_OUTBOX_FLUSH_MS = 60_000;
const DEFAULT_TRACE_STORE_PATH = "./data/traces.json";
const DEFAULT_POLICY_AUDIT_PATH = "./data/policy-audit.jsonl";
const DEFAULT_API_PORT = 8787;
const DEFAULT_ALLOWED_ORIGINS = ["http://localhost:3000"];

export interface BuildAppOptions {
  /**
   * How often, in milliseconds, the "API server running" lock is checked (database mode).
   * Tests shorten it; a running server uses the default, PRESENCE_HEARTBEAT_MS (5 seconds),
   * which is also used for 0 or less.
   */
  presenceHeartbeatMs?: number;
  /** Developer tools on the server (roadmap 18). Default: on outside production, off in production. */
  devTools?: boolean;
  /** Where labelled turns are written; tests point it at a temporary folder. */
  labelStore?: LabelFileStore;
  /**
   * Where the server logs. Default: standard output. The eval harness sends
   * them to standard error, so a suite's JSON report on standard output stays
   * parseable by the gate.
   */
  logger?: boolean | { level?: string; stream?: NodeJS.WritableStream };
  /** Test seam: the Langfuse review queues. Default: Langfuse when configured, otherwise none. */
  reviewQueues?: ReviewQueues;
  reviewOutboxPath?: string;
  feedbackStorePath?: string;
  /** Where server-owned conversations are kept (roadmap 11). */
  conversationStorePath?: string;
  /** Complaints and customers who need care, handed to a person (roadmap 13). */
  handoffStorePath?: string;
  /** Customer goals; default from EUNOMIA_DATABASE_URL (Postgres), else in memory. */
  goalStore?: GoalReader;
  /** Test seam: Langfuse alerts Eunomia acts on. Default: built from the environment. */
  alertGuard?: AlertGuard;
  /** Test seam: the alert webhook's secret. Default: EUNOMIA_LANGFUSE_WEBHOOK_SECRET. */
  alertWebhookSecret?: string;
  /** Test seam: the denial-of-wallet guard. Default: built from the environment (spend-config.ts). */
  spendGuard?: SpendGuard;
  spendLedgerPath?: string;
  /** Test seam: where turn spans go. Default: Langfuse when configured, otherwise nothing. */
  turnTelemetry?: TurnTelemetry;
  /** Test seam: replace chosen turn ports (e.g. a classifier that throws) in both channels. */
  chatTurnDeps?: Partial<ChatTurnDeps>;
  /** Deadline for one turn; default EUNOMIA_TURN_DEADLINE_MS or 20 s. */
  turnDeadlineMs?: number;
  /** Per-customer turn limit; default EUNOMIA_RATE_LIMIT_PER_MINUTE (30) per minute. */
  rateLimit?: RateLimitConfig;
  /** The per-customer limiter itself (tests); otherwise built from `rateLimit` as below. */
  rateLimiter?: RateLimiter;
  /** Maintenance switch file; default EUNOMIA_MAINTENANCE_FILE or ./data/maintenance.json. */
  maintenanceFile?: string;
  /** What runs after a reviewer approves, per action type; defaults to the production set. */
  approvalExecutors?: ApprovalExecutors;
  approvalStorePath?: string;
  /** Where platform writes are recorded without a database (docs/platform-tools.md, Writes). */
  writeStorePath?: string;
  /** Test seam: the platform's bound writes and data. Default: this installation's tools.json. */
  platformWrites?: {
    sink: WriteSink | null;
    savingsFor: SavingsSourceFor;
    readsFor?: ReturnType<typeof platformDataReads>;
  };
  challengeStorePath?: string;
  traceStorePath?: string;
  policyAuditPath?: string;
  policyAuditStrictOutcomes?: Array<PolicyAuditRecord["outcome"]>;
  outputGuardCheck?: (reply: string) => GuardrailResult;
  exposeGuardrailVerdict?: boolean;
  onlineComposer?: OnlineComposer;
  /** Backward-compat alias while callers migrate to outputGuardCheck. */
  outputGuardOverride?: (reply: string) => GuardrailResult;
  inboundRouteConfig?: InboundRouteConfig;
  /** Test seam: where inbound message ids are kept. Default: Postgres with a database, else memory. */
  inboundReplayGuard?: InboundReplayGuard;
  /** Test seam: where Idempotency-Key replies are kept. Default: Postgres with a database, else memory. */
  idempotentReplies?: IdempotentReplyStore;
  /** Test seam: the model and tool breakers. Default: Postgres with a database (no trace file), else memory. */
  breakers?: DependencyBreakers;
  /** Test seam: the public API's stores. Default: Postgres, or no public API without a database. */
  publicApi?: Pick<PublicApiDeps, "keys" | "publicConversations" | "customerGrants">;
  inboundPolicyEvaluator?: (intent: Intent) => IntentPolicyDecision;
  allowedCorsOrigins?: string[];
  /** Test seam: the live-event stream's limits (realtime/live-stream.ts). Default: LIVE_STREAM_LIMITS. */
  realtimeStreamLimits?: Partial<LiveStreamLimits>;
}

interface AppServices {
  approvalService: ApprovalService;
  challengeService: ChallengeService;
  /** Delivers review requests to Langfuse's queue; null when Langfuse is not configured. */
  reviewOutbox?: ReviewOutbox | null;
  traceService: TraceService;
  policyAuditService: PolicyAuditService;
}

interface ChatRouteDeps {
  approvalService: ApprovalService;
  traceService: TraceService;
  policyAuditService: PolicyAuditService;
  strictAuditOutcomes: Set<PolicyAuditRecord["outcome"]>;
  outputGuardCheck?: (reply: string) => GuardrailResult;
  exposeGuardrailVerdict: boolean;
  onlineComposer?: OnlineComposer;
  turnDepsOverride?: Partial<ChatTurnDeps>;
  turnDeadlineMs?: number;
  rateLimiter: RateLimiter;
  turnTelemetry: TurnTelemetry;
  spendGuard: SpendGuard;
  alertGuard: AlertGuard;
  conversations: ConversationStore;
  handoff: HandoffChannel;
  goals: GoalReader;
  devTools: boolean;
  writes: WriteService;
  realtimeStreamLimits?: Partial<LiveStreamLimits>;
  idempotentReplies: IdempotentReplyStore;
  breakers?: DependencyBreakers;
}

export function resolveExposeGuardrailVerdict(optionValue?: boolean, envValue?: string): boolean {
  if (optionValue !== undefined) {
    return optionValue;
  }

  if (envValue === undefined || envValue.trim() === "") {
    return false;
  }

  const normalized = envValue.trim().toLowerCase();
  if (normalized === "1" || normalized === "true" || normalized === "yes") {
    return true;
  }
  if (normalized === "0" || normalized === "false" || normalized === "no") {
    return false;
  }

  throw new Error(
    `Invalid EUNOMIA_EXPOSE_GUARDRAIL_VERDICT value: ${envValue}. Use true/false (or 1/0).`,
  );
}

function resolveStorePath(
  optionValue: string | undefined,
  envValue: string | undefined,
  defaultValue: string,
): string {
  return optionValue ?? envValue ?? defaultValue;
}

function normalizeCorsOrigin(value: string, source: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${source} contains invalid origin URL: ${value}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${source} only supports http/https origins: ${value}`);
  }

  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
    throw new Error(`${source} must contain origin only (no path/query/hash): ${value}`);
  }

  return parsed.origin;
}

function normalizeCorsOriginList(values: string[], source: string): string[] {
  if (values.length === 0) {
    throw new Error(`${source} must define at least one origin`);
  }

  return Array.from(
    new Set(
      values
        .map((value) => value.trim())
        .filter((value) => value.length > 0)
        .map((value) => normalizeCorsOrigin(value, source)),
    ),
  );
}

export function resolveAllowedCorsOrigins(
  optionValue?: string[],
  envValue?: string,
  nodeEnv?: string,
): string[] {
  if (optionValue !== undefined) {
    return normalizeCorsOriginList(optionValue, "BuildAppOptions.allowedCorsOrigins");
  }

  if (envValue === undefined || envValue.trim() === "") {
    if (nodeEnv === "test") {
      return [...DEFAULT_ALLOWED_ORIGINS];
    }

    throw new Error(
      "Missing EUNOMIA_ALLOWED_ORIGINS. Set a comma-separated allowlist of exact http(s)://host[:port] origins.",
    );
  }

  return normalizeCorsOriginList(envValue.split(","), "EUNOMIA_ALLOWED_ORIGINS");
}

/**
 * Live turn spans go through the Langfuse SDK (one tracer provider per
 * process, made on first use); the sink then sends only the turn's scores,
 * so a trace never gets a second, hand-built root span.
 */
let processTurnTelemetry: TurnTelemetry | null = null;

function turnTelemetryFromEnv(): TurnTelemetry {
  const config = langfuseConfigFromEnv(process.env);
  if (config === null) return noopTurnTelemetry;
  processTurnTelemetry ??= createLangfuseTelemetry(config, {
    environment: tracingEnvironmentFromEnv(process.env),
    onError: (error) => console.warn("Langfuse span export failed (turn unaffected):", error),
  });
  return processTurnTelemetry;
}

function createTraceSink(): TraceSink | undefined {
  const config = langfuseConfigFromEnv(process.env);
  if (config === null) return undefined;
  return new LangfuseSink(
    config,
    fetch,
    (error) => console.warn("Langfuse export failed (turn unaffected):", error),
    { spans: false },
  );
}

function createServices(
  paths: {
    approvalStorePath: string;
    challengeStorePath: string;
    traceStorePath: string;
    policyAuditPath: string;
  },
  executors: ApprovalExecutors,
  /** Traces and approvals in Postgres (roadmap 11a), when there is a database and no path was given. */
  traceRepository?: TraceRepository,
  approvalRepository?: ApprovalRepository,
  challengeRepository?: ChallengeRepository,
  policyAuditStore?: PolicyAuditStore,
  approvalLog?: ApprovalLog,
): AppServices {
  return {
    approvalService: new ApprovalService(
      approvalRepository ?? new FileApprovalStore(paths.approvalStorePath),
      { executors, ...(approvalLog ? { log: approvalLog } : {}) },
    ),
    challengeService: new ChallengeService(
      challengeRepository ?? new FileChallengeStore(paths.challengeStorePath),
    ),
    traceService: new TraceService(
      traceRepository ?? new FileTraceStore(paths.traceStorePath),
      createTraceSink(),
    ),
    policyAuditService: new PolicyAuditService(
      policyAuditStore ?? new JsonlPolicyAuditStore(paths.policyAuditPath),
    ),
  };
}

function registerRoutes(
  app: ReturnType<typeof Fastify>,
  services: AppServices,
  chatDeps: ChatRouteDeps,
  inboundDeps: InboundRouteDeps,
  allowedCorsOrigins: string[],
  inboundRouteConfig: InboundRouteConfig | undefined,
): void {
  registerChatRoutes(
    app,
    chatDeps.approvalService,
    chatDeps.traceService,
    chatDeps.policyAuditService,
    {
      strictAuditOutcomes: chatDeps.strictAuditOutcomes,
      outputGuardCheck: chatDeps.outputGuardCheck,
      exposeGuardrailVerdict: chatDeps.exposeGuardrailVerdict,
      onlineComposer: chatDeps.onlineComposer,
      turnDepsOverride: chatDeps.turnDepsOverride,
      turnDeadlineMs: chatDeps.turnDeadlineMs,
      rateLimiter: chatDeps.rateLimiter,
      turnTelemetry: chatDeps.turnTelemetry,
      spendGuard: chatDeps.spendGuard,
      alertGuard: chatDeps.alertGuard,
      conversations: chatDeps.conversations,
      handoff: chatDeps.handoff,
      goals: chatDeps.goals,
      devTools: chatDeps.devTools,
      flaggedTurns: services.reviewOutbox ?? null,
      writes: chatDeps.writes,
      idempotentReplies: chatDeps.idempotentReplies,
      ...(chatDeps.breakers ? { breakers: chatDeps.breakers } : {}),
    },
  );
  registerApprovalRoutes(app, services.approvalService);
  registerWriteRoutes(app, chatDeps.writes);
  registerChallengeRoutes(
    app,
    services.challengeService,
    services.traceService,
    services.reviewOutbox ?? null,
  );
  // Trace JSON and the live event stream feed the observability pane: developer tools only.
  if (chatDeps.devTools) {
    registerTraceRoutes(app, services.traceService);
    registerRealtimeRoutes(app, allowedCorsOrigins, chatDeps.realtimeStreamLimits);
  }
  registerInboundRoutes(app, inboundDeps, inboundRouteConfig);
}

/**
 * Readiness for a store kept in Postgres: its table exists (the store's own
 * ready(), an idempotent "create table if not exists" run at most once) and a
 * bounded read of that table answers. The read only selects; the pool's time
 * limits (3 s to connect, 5 s per statement, 6 s client wait) stop it hanging
 * on a slow database. /ready is public, so its answer stays generic and the
 * database's own error (host, port, role, database name) goes to the log
 * only. A result is reused for 30 seconds (a failure for 5), as the
 * dependency probes are, so frequent load-balancer polls never pile onto a
 * slow database or take the pool's few connections from real turns.
 *
 * The cached "ok" follows the pool: when the pool reports a lost connection
 * (its "error" event, for example when the database restarts or is stopped),
 * the next check asks the database again instead of trusting an "ok" up to
 * 30 seconds old. So /ready notices a lost database by itself, not only
 * through the server lock. To avoid flapping, those error-driven checks run at
 * most once a second per store: a database that drops several connections at
 * once (one error each), or keeps dropping them, costs one extra small read a
 * second, not one per error or per poll. An error is never forgotten: one that
 * arrives inside that second is checked as soon as the second is over. A
 * cached failure is left alone; it already expires after 5 seconds.
 */
const DATABASE_STORE_CHECK_CACHE_MS = 30_000;
/** A failure is reused for less time, so a recovered database takes traffic again sooner. */
const DATABASE_STORE_FAILURE_CACHE_MS = 5_000;
/** The least time between two checks that a pool error asks for (see above). */
const DATABASE_STORE_ERROR_RECHECK_MS = 1_000;

export function databaseStoreCheck(
  pool: pg.Pool,
  store: { ready(): Promise<void> },
  table: "policy_audit" | "approvals" | "traces",
  log: { warn(details: object, message: string): void },
  now: () => number = Date.now,
): () => Promise<string> {
  let last: { at: number; result: Promise<string>; failed: boolean } | null = null;
  /** When the pool last reported a lost connection. */
  let poolErrorAt: number | null = null;
  /** When a pool error last made a check run early. */
  let errorRecheckAt: number | null = null;
  pool.on("error", () => {
    poolErrorAt = now();
  });
  const run = async () => {
    try {
      await store.ready();
      await pool.query(`select 1 from ${table} limit 1`);
      return "ok (database)";
    } catch (error) {
      log.warn({ err: error, table }, "readiness: database store unavailable");
      return "unavailable: database not reachable or table not ready";
    }
  };
  const start = () => {
    const entry = { at: now(), result: run(), failed: false };
    void entry.result.then((answer) => {
      entry.failed = !answer.startsWith("ok");
    });
    last = entry;
    return entry.result;
  };
  return () => {
    if (last === null) return start();
    const keepFor = last.failed ? DATABASE_STORE_FAILURE_CACHE_MS : DATABASE_STORE_CHECK_CACHE_MS;
    const errorSinceLastCheck = !last.failed && poolErrorAt !== null && poolErrorAt >= last.at;
    const errorRecheckAllowed =
      errorRecheckAt === null || now() - errorRecheckAt >= DATABASE_STORE_ERROR_RECHECK_MS;
    if (errorSinceLastCheck && errorRecheckAllowed) {
      errorRecheckAt = now();
      return start();
    }
    if (now() - last.at >= keepFor) return start();
    return last.result;
  };
}

/**
 * In production the records the API keeps (approvals, traces, the policy
 * audit log, conversations, spend counts) must live in the database. Without
 * EUNOMIA_DATABASE_URL those stores fall back to JSON files on the server's
 * own disk (and goals to memory): lost when a container restarts, split
 * between copies of the server, and outside any backup, which breaks the
 * audit log's guarantees. So production refuses to start instead. A
 * deployment that wants files on purpose (a single-machine showcase) says so
 * with EUNOMIA_ALLOW_FILE_STORES=on, exactly that word.
 */
export function assertDurableStorageForProduction(
  env: NodeJS.ProcessEnv = process.env,
): "not production" | "database" | "files allowed" {
  if (env.NODE_ENV !== "production") return "not production";
  if ((env.EUNOMIA_DATABASE_URL ?? "").trim() !== "") return "database";
  if (env.EUNOMIA_ALLOW_FILE_STORES === "on") return "files allowed";
  throw new Error(
    "EUNOMIA_DATABASE_URL is not set: in production the API refuses to keep approvals, traces and the policy audit log in local files. Set EUNOMIA_DATABASE_URL to the PostgreSQL address, or set EUNOMIA_ALLOW_FILE_STORES=on to keep files on purpose.",
  );
}

/**
 * One Postgres pool per server when EUNOMIA_DATABASE_URL is set, shared by
 * every store that lives there (goals, conversations), closed with the
 * server. Null without the setting.
 */
export function databasePoolFor(app: ReturnType<typeof Fastify>): pg.Pool | null {
  const url = process.env.EUNOMIA_DATABASE_URL;
  if (!url) return null;
  const pool = new pg.Pool({ connectionString: url, max: 5, ...POSTGRES_TIME_LIMITS });
  // A connection the database ends, idle or checked out by a store, is logged rather
  // than stopping the whole server (shared/pg-pool-errors.ts says why).
  watchPoolErrors(pool, app.log);
  app.addHook("onClose", async () => pool.end());
  return pool;
}

/**
 * The goal store through the goals feature hook (domain/goals-feature.ts):
 * the domain's goal code registers it, and the core never imports it. Every
 * installation gets a store, as before, so /ready and a customer's record
 * read the same; a domain with goals and nothing registered stops the start.
 */
function goalsFor(
  given: GoalReader | undefined,
  app: ReturnType<typeof Fastify>,
  pool: pg.Pool | null,
  goalsOn: boolean,
): OpenGoals {
  const feature = goalsFeature();
  if (feature) return feature.open({ given, pool, log: app.log });
  if (goalsOn) throw new Error(NO_GOALS_FEATURE);
  const none: GoalReader = given ?? { current: async () => null, history: async () => [] };
  return {
    reader: none,
    probe: async () => ({ status: "not configured", detail: "no goals in this domain" }),
    registerRoutes: () => {},
  };
}

/**
 * Time limits for goal reads and writes. A goal read happens before a turn's
 * deadline starts, so without them a Postgres that stops answering held the
 * turn with no limit; now the read fails and the turn goes on without the
 * goal (routes/chat.ts). Not retried: the turn has its own fallback.
 */
export const POSTGRES_TIME_LIMITS = {
  /** Getting a connection from the pool, or opening one. */
  connectionTimeoutMillis: 3_000,
  /** Postgres stops a statement running longer than this. */
  statement_timeout: 5_000,
  /** The client stops waiting for an answer after this. */
  query_timeout: 6_000,
} as const;

/**
 * Handoffs in Postgres with a database (roadmap 11a) unless a path was given;
 * on disk otherwise; in memory for unit tests that name no path, like
 * conversations.
 */
function handoffChannelFor(optionPath: string | undefined, pool: pg.Pool | null): HandoffChannel {
  if (!optionPath && pool) return new PostgresHandoffChannel(pool);
  const configured = optionPath ?? process.env.EUNOMIA_HANDOFF_STORE_PATH;
  if (!configured && process.env.NODE_ENV === "test") return memoryHandoffChannel();
  return new FileHandoffChannel(
    new FileJsonRecordStore<HandoffRequest>(configured ?? DEFAULT_HANDOFF_STORE_PATH),
  );
}

/**
 * Conversations in Postgres when EUNOMIA_DATABASE_URL is set (roadmap 11a);
 * a path given to buildApp still wins, so a test or an end-to-end run keeps
 * its own folder. Otherwise on disk at the configured path; unit tests that
 * name no path keep them in memory, so a test never writes into the dev
 * server's data folder (the spend guard is off in tests for the same reason).
 */
function conversationStoreFor(
  optionPath: string | undefined,
  pool: pg.Pool | null,
  app: ReturnType<typeof Fastify>,
): ConversationStore {
  if (!optionPath && pool) {
    const store = new PostgresConversationStore(pool);
    store
      .ready()
      .catch((error: unknown) =>
        app.log.error({ err: error }, "conversation table migration failed"),
      );
    return store;
  }
  const configured = optionPath ?? process.env.EUNOMIA_CONVERSATION_STORE_PATH;
  if (!configured && process.env.NODE_ENV === "test") {
    let rows: Conversation[] = [];
    return new JsonConversationStore({
      list: async () => structuredClone(rows),
      save: async (next) => {
        rows = structuredClone(next);
      },
    });
  }
  return new JsonConversationStore(
    new FileJsonRecordStore<Conversation>(configured ?? DEFAULT_CONVERSATION_STORE_PATH),
  );
}

export function buildApp(options: BuildAppOptions = {}) {
  // The installation's domain pack, checked in full before anything reads it (E04 gap G4).
  assertInstallationPack();
  const app = Fastify({ logger: withLogRedaction(options.logger) });
  // While stopping, replies end their connection, so kept-open connections do not hold the stop.
  closeConnectionsWhileStopping(app);
  // Before any route: a route with no sign-in check, and not listed as open, stops the start.
  guardRouteSignIn(app);
  // Likewise a signed-in route with no role check, unless ANY_SIGNED_IN_ROUTES says why (E04, G2).
  guardRouteRoles(app);
  // The public API's routes and the key scope each asks for, for the Policy Studio (E04, R8).
  const platformKeyRoutes = collectPlatformKeyRoutes(app);
  // One Postgres pool for every store that lives there, when EUNOMIA_DATABASE_URL is set.
  const pool = databasePoolFor(app);
  // Lets `platform-key move-legacy` see that this server is running, even while idle. While
  // the lock is not held, the public API answers 503 and /ready fails (a server that has lost
  // it must not serve unseen). An unreachable database does not stop the start: it keeps retrying.
  const presence = pool
    ? new ApiPresenceHolder(process.env.EUNOMIA_DATABASE_URL!, app.log, {
        heartbeatMs: options.presenceHeartbeatMs,
      })
    : null;
  if (presence) {
    app.addHook("onReady", () => presence.start());
    app.addHook("onClose", () => presence.stop());
  }
  /**
   * Anything that escapes a route is answered from the error catalogue, never
   * with the internal message (Fastify's default 500 body echoes it, which was
   * verified by a test). Client errors such as unreadable JSON are input_invalid;
   * everything else is internal. The real cause goes to the log only.
   */
  app.setErrorHandler((error, request, reply) => {
    const statusCode = (error as { statusCode?: number }).statusCode;
    const clientError = statusCode !== undefined && statusCode >= 400 && statusCode < 500;
    const errorClass = clientError ? "input_invalid" : "internal";
    request.log.error({ err: error, errorClass }, "request failed; answered from the catalogue");
    void reply
      .status(ERROR_CATALOGUE[errorClass].httpStatus)
      .send(errorReplyBody(new TurnError(errorClass, "escaped route error"), request.id));
  });
  const approvalStorePath = resolveStorePath(
    options.approvalStorePath,
    process.env.EUNOMIA_APPROVAL_STORE_PATH,
    DEFAULT_APPROVAL_STORE_PATH,
  );
  const challengeStorePath = resolveStorePath(
    options.challengeStorePath,
    process.env.EUNOMIA_CHALLENGE_STORE_PATH,
    DEFAULT_CHALLENGE_STORE_PATH,
  );
  const traceStorePath = resolveStorePath(
    options.traceStorePath,
    process.env.EUNOMIA_TRACE_STORE_PATH,
    DEFAULT_TRACE_STORE_PATH,
  );
  const policyAuditPath = resolveStorePath(
    options.policyAuditPath,
    process.env.EUNOMIA_POLICY_AUDIT_PATH,
    DEFAULT_POLICY_AUDIT_PATH,
  );
  const policyAuditStrictOutcomes = resolvePolicyAuditStrictOutcomes(
    options.policyAuditStrictOutcomes,
    process.env.EUNOMIA_POLICY_AUDIT_STRICT_OUTCOMES,
  );
  const allowedCorsOrigins = resolveAllowedCorsOrigins(
    options.allowedCorsOrigins,
    process.env.EUNOMIA_ALLOWED_ORIGINS,
    process.env.NODE_ENV,
  );
  // Checked before any route exists, so a server that would lose its records never listens.
  if (assertDurableStorageForProduction() === "files allowed") {
    app.log.warn(
      "EUNOMIA_ALLOW_FILE_STORES=on: production keeps its records in local files, not the database",
    );
  }
  const exposeGuardrailVerdict = resolveExposeGuardrailVerdict(
    options.exposeGuardrailVerdict,
    process.env.EUNOMIA_EXPOSE_GUARDRAIL_VERDICT,
  );
  const turnDeadlineMs =
    options.turnDeadlineMs ?? (Number(process.env.EUNOMIA_TURN_DEADLINE_MS) || undefined);
  /**
   * Maintenance switch, read on every customer turn (web chat and inbound).
   * Reviewer and approval routes stay open, so approvals can still be decided.
   */
  const maintenanceFile =
    options.maintenanceFile ?? process.env.EUNOMIA_MAINTENANCE_FILE ?? "./data/maintenance.json";
  /**
   * CORS first, so every reply carries it, the maintenance 503 included: a
   * browser blocks a cross-origin reply without it, and the customer would
   * have seen a network failure instead of the maintenance message (found
   * 2026-11-04). Retry-After is exposed so the page can say when Eunomia is back.
   */
  void app.register(cors, {
    origin(origin, callback) {
      if (origin === undefined) {
        callback(null, true);
        return;
      }

      callback(null, allowedCorsOrigins.includes(origin));
    },
    /**
     * Set explicitly: @fastify/cors 11 narrowed its default to GET,HEAD,POST,
     * which would make browsers refuse the web app's PUT, PATCH and DELETE
     * calls (for example PUT /v1/goal). This is the list version 10 sent.
     */
    methods: "GET,HEAD,PUT,PATCH,POST,DELETE",
    exposedHeaders: ["retry-after", "idempotent-replayed"],
  });
  void app.after(() => {
    app.addHook("onRequest", async (request, reply) => {
      const publicMessage =
        (request.url.startsWith("/public/v1/conversations/") &&
          request.url.endsWith("/messages")) ||
        request.url.startsWith("/public/v1/writes/");
      // A write's confirmation changes the customer's account: paused with the turns.
      const customerTurn =
        request.method === "POST" &&
        (request.url === "/v1/chat" ||
          request.url.startsWith("/v1/inbound/") ||
          request.url.startsWith("/v1/writes/") ||
          publicMessage);
      if (!customerTurn) return;
      const state = await readMaintenance(maintenanceFile);
      if (!state.on) return;
      if (state.reason !== "scheduled") {
        request.log.error(
          { maintenanceFile, reason: state.reason },
          "maintenance switch unreadable; failing closed",
        );
      }
      const response = maintenanceResponse(state.retryAfterSeconds, request.id);
      return reply
        .status(503)
        .headers(response.headers)
        .send(publicMessage ? publicErrorFromCatalogue(response.body) : response.body);
    });
  });

  /*
   * Rate limits are kept in PostgreSQL when this server keeps its turns'
   * records there, so every API copy on the database shares one count (doc
   * 19 section 4, item 9). A server given a trace file (tests, e2e) is a
   * single copy: its limits stay in memory, so test files running side by
   * side never share a customer's count.
   */
  const limiterFor = (config: RateLimitConfig, scope: RateLimitScope): RateLimiter => {
    const shared = Boolean(pool && !options.traceStorePath);
    // Said once at start, so an operator running several copies can see the count is shared.
    app.log.info(
      { rateLimitScope: scope, rateLimitStore: shared ? "postgres" : "memory" },
      shared
        ? "rate limit kept in PostgreSQL: shared by every API copy on this database"
        : "rate limit kept in this process's memory: each API copy counts on its own",
    );
    return pool && shared
      ? new PostgresRateLimiter(pool, config, scope, {
          onBackgroundError: (error) => app.log.warn({ err: error }, "rate limit sweep failed"),
        })
      : new CustomerRateLimiter(config);
  };
  // One limiter for every channel: a customer's limit counts turns however they arrive.
  const customerRateLimit = options.rateLimit ?? rateLimitFromEnv();
  const rateLimiter = options.rateLimiter ?? limiterFor(customerRateLimit, "customer");
  /*
   * The model and tool breakers are kept in PostgreSQL when this server keeps
   * its turns' records there, so when one API copy finds a model or tool down
   * every copy on the database stops calling it (doc 19 section 4, item 9).
   * One set for every channel. A server given a trace file (tests, e2e) is a
   * single copy: each channel keeps its own set in memory, as before, so test
   * files running side by side never trip each other's breakers.
   */
  const sharedBreakers = Boolean(pool && !options.traceStorePath);
  const breakers: DependencyBreakers | undefined =
    options.breakers ??
    (pool && sharedBreakers
      ? new SharedBreakers(pool, breakersFromEnv(), {
          onError: (error, action) =>
            app.log.warn(
              { err: error, breakerAction: action },
              "shared breaker store failed; this copy's own breakers still apply",
            ),
        })
      : undefined);
  // Said once at start, so an operator running several copies can see the breakers are shared.
  const breakerStore = breakers instanceof SharedBreakers ? "postgres" : "memory";
  /*
   * A model whose quota ran out stays off for every copy for up to an hour
   * (QUOTA_BREAKER_SHARED_MS), also across a restart: say so at start, with
   * when each closes, so an operator is not left wondering why a model is
   * unused (docs/runbooks/model-quota-breaker.md). Not awaited: start-up
   * never waits on it, and a failed read is only logged.
   */
  if (breakers instanceof SharedBreakers) {
    breakers
      .openQuotaBreakers()
      .then((open) => {
        if (open.length === 0) return;
        app.log.warn(
          { quotaBreakers: open, errorClass: "model_quota_exhausted" },
          "model quota breakers still open from before this start: these models are not called until each closes or an operator resets it (docs/runbooks/model-quota-breaker.md)",
        );
      })
      .catch((error: unknown) =>
        app.log.warn({ err: error }, "could not list open model quota breakers at start"),
      );
  }
  app.log.info(
    { breakerStore },
    breakerStore === "postgres"
      ? "model and tool breakers kept in PostgreSQL: one copy finding a dependency down stops every copy calling it"
      : "model and tool breakers kept in this process's memory: each API copy opens its own",
  );
  const executors = options.approvalExecutors ?? defaultApprovalExecutors();
  // Refuse to start if an action the policy can send to a reviewer could never run.
  assertExecutorsCover(executors);
  // Each store is in Postgres with a database, unless a path was given (tests, e2e).
  const traceRepository =
    pool && !options.traceStorePath ? new PostgresTraceRepository(pool) : undefined;
  const approvalRepository =
    pool && !options.approvalStorePath ? new PostgresApprovalRepository(pool) : undefined;
  /**
   * The one approvals object this server uses: the approval service, the
   * reviewer queue and the stuck-request check all share it, so with the
   * record file there is one store object and one write queue (issue #230).
   */
  const approvals =
    approvalRepository ?? new JsonApprovalRepository(new FileApprovalStore(approvalStorePath));
  const policyAuditStore =
    pool && !options.policyAuditPath ? new PostgresPolicyAuditStore(pool) : undefined;
  const services = createServices(
    {
      approvalStorePath,
      challengeStorePath,
      traceStorePath,
      policyAuditPath,
    },
    executors,
    traceRepository,
    approvals,
    pool && !options.challengeStorePath ? new PostgresChallengeRepository(pool) : undefined,
    policyAuditStore,
    app.log,
  );
  /**
   * A request whose result could not be recorded stays "executing" for ever
   * and nothing runs it again (docs/runbooks/approval-stuck-executing.md).
   * Each server counts such requests at start and every few minutes and logs
   * a warning when there are any. It only reads.
   */
  let stuckTimer: ReturnType<typeof setInterval> | undefined;
  app.addHook("onReady", async () => {
    void warnAboutStuckExecuting(approvals, app.log);
    stuckTimer = setInterval(
      () => void warnAboutStuckExecuting(approvals, app.log),
      STUCK_EXECUTING_CHECK_EVERY_MS,
    );
    stuckTimer.unref();
  });
  app.addHook("onClose", async () => clearInterval(stuckTimer));
  /**
   * Human review requests go to a Langfuse annotation queue through an outbox
   * file, so a Langfuse outage never loses one (roadmap 17b).
   */
  const langfuse = langfuseConfigFromEnv(process.env);
  const reviewQueues =
    options.reviewQueues ?? (langfuse ? new LangfuseReviewQueues(langfuse) : null);
  let reviewOutbox: ReviewOutbox | null = null;
  if (reviewQueues) {
    const outbox = new ReviewOutbox({
      // In Postgres with a database (roadmap 11a), unless a path was given (tests, e2e).
      store:
        pool && !options.reviewOutboxPath
          ? new PostgresOutboxRepository(pool)
          : new FileJsonRecordStore<OutboxEntry>(
              resolveStorePath(
                options.reviewOutboxPath,
                process.env.EUNOMIA_REVIEW_OUTBOX_PATH,
                DEFAULT_REVIEW_OUTBOX_PATH,
              ),
            ),
      queues: reviewQueues,
      log: app.log,
      newId: () => randomUUID(),
    });
    reviewOutbox = outbox;
    const timer = setInterval(() => void outbox.flush(), REVIEW_OUTBOX_FLUSH_MS);
    timer.unref();
    app.addHook("onClose", async () => clearInterval(timer));
  }
  services.reviewOutbox = reviewOutbox;
  /** Thumbs up / down: kept locally, scored and queued in Langfuse through the same outbox. */
  // In Postgres with a database (roadmap 11a), unless a path was given (tests, e2e).
  const feedbackStore =
    pool && !options.feedbackStorePath
      ? new PostgresFeedbackStore(pool)
      : new FileJsonRecordStore<FeedbackRecord>(
          resolveStorePath(
            options.feedbackStorePath,
            process.env.EUNOMIA_FEEDBACK_STORE_PATH,
            DEFAULT_FEEDBACK_STORE_PATH,
          ),
        );
  const feedbackService = new FeedbackService({ store: feedbackStore, outbox: reviewOutbox });
  const turnTelemetry = options.turnTelemetry ?? turnTelemetryFromEnv();
  const spendGuard =
    options.spendGuard ??
    spendGuardFromEnv(
      process.env,
      resolveStorePath(
        options.spendLedgerPath,
        process.env.EUNOMIA_SPEND_LEDGER_PATH,
        DEFAULT_SPEND_LEDGER_PATH,
      ),
      {
        ceilingReached: (details) =>
          // The owner's email comes from an Azure Monitor alert on this log line (plan, layer 2).
          app.log.error(
            { ...details, errorClass: "spend_ceiling_reached" },
            "monthly paid-model ceiling reached; every turn is now served by the offline model",
          ),
      },
      pool && !options.spendLedgerPath ? new PostgresSpendLedger(pool) : undefined,
    );
  /**
   * Langfuse alerts (owner decision 2026-11-04): an alert configured as
   * "offline_only" pauses live models while it fires; every alert is logged
   * for the owner. EUNOMIA_ALERT_ACTIONS_JSON maps monitor ids to actions.
   */
  const alertGuard =
    options.alertGuard ??
    new LangfuseAlertGuard({
      actions: alertActionsFromEnv(process.env.EUNOMIA_ALERT_ACTIONS_JSON),
      log: app.log,
    });
  const handoff = handoffChannelFor(options.handoffStorePath, pool);
  const goals = goalsFor(
    options.goalStore,
    app,
    pool,
    domainPack(installationSettings().domain).features.goals,
  );
  const conversations = conversationStoreFor(options.conversationStorePath, pool, app);
  /**
   * Platform writes (giving notice, a missed bin): recorded in Postgres with a database,
   * else in a record file. Bound by this installation's tools.json; with
   * nothing bound, no card is ever offered.
   */
  const platformWrites = options.platformWrites ?? {
    sink: installationToolBindings().writes,
    savingsFor: installationToolBindings().savings,
    readsFor: installationToolBindings().reads,
  };
  const writeRepository: WriteRepository =
    pool && !options.writeStorePath
      ? new PostgresWriteRepository(pool)
      : new JsonWriteRepository(
          resolveStorePath(
            options.writeStorePath,
            process.env.EUNOMIA_WRITE_STORE_PATH,
            DEFAULT_WRITE_STORE_PATH,
          ),
        );
  const writes = new WriteService(writeRepository, {
    pack: domainPack(installationSettings().domain),
    sink: platformWrites.sink,
    savingsFor: platformWrites.savingsFor,
    readsFor: platformWrites.readsFor ?? null,
    now: () => Date.now(),
    newId: () => randomUUID(),
    publish: (event) => realtimeEventBus.publish(event),
    log: app.log,
  });
  const chatRouteDeps: ChatRouteDeps = {
    approvalService: services.approvalService,
    traceService: services.traceService,
    policyAuditService: services.policyAuditService,
    strictAuditOutcomes: new Set(policyAuditStrictOutcomes),
    outputGuardCheck: options.outputGuardCheck ?? options.outputGuardOverride,
    exposeGuardrailVerdict,
    onlineComposer: options.onlineComposer,
    turnDepsOverride: options.chatTurnDeps,
    turnDeadlineMs,
    rateLimiter,
    turnTelemetry,
    spendGuard,
    alertGuard,
    conversations,
    handoff,
    goals: goals.reader,
    devTools: options.devTools ?? devToolsEnabled(),
    realtimeStreamLimits: options.realtimeStreamLimits,
    writes,
    // Shared by every API copy on the database, so a retried turn is replayed whichever copy it reaches.
    idempotentReplies:
      options.idempotentReplies ??
      (pool
        ? new PostgresIdempotentReplies(pool, {
            onBackgroundError: (error) =>
              app.log.warn({ err: error }, "idempotent reply sweep or wait failed"),
          })
        : new MemoryIdempotentReplies()),
    ...(breakers ? { breakers } : {}),
  };
  const inboundRouteDeps: InboundRouteDeps = {
    approvalService: services.approvalService,
    traceService: services.traceService,
    policyAuditService: services.policyAuditService,
    strictAuditOutcomes: new Set(policyAuditStrictOutcomes),
    policyEvaluator: options.inboundPolicyEvaluator,
    // One output check for every channel: inbound used to ignore the configured one.
    outputGuardCheck: options.outputGuardCheck ?? options.outputGuardOverride,
    turnDepsOverride: options.chatTurnDeps,
    turnDeadlineMs,
    rateLimiter,
    turnTelemetry,
    spendGuard,
    alertGuard,
    handoff,
    goals: goals.reader,
    // Shared by every API copy on the database, so a replay is refused whichever copy it reaches.
    replayGuard:
      options.inboundReplayGuard ??
      (pool
        ? new PostgresInboundReplayGuard(pool, (error) =>
            app.log.warn({ err: error }, "inbound replay sweep failed; retried next minute"),
          )
        : new MemoryInboundReplayGuard()),
    ...(breakers ? { breakers } : {}),
  };
  // Spans are batched; send what is left when the server stops.
  app.addHook("onClose", async () => turnTelemetry.flush());

  /** Liveness: the process is up. Readiness (/ready) says whether turns can be served safely. */
  app.get("/health", async () => ({ status: "ok" }));
  /**
   * Optional dependencies, probed without cost (roadmap item 2). They never
   * fail readiness: without them turns are still answered (offline reply,
   * spans dropped, review requests kept in the outbox); they show as degraded.
   */
  const ollamaBase = (process.env.EUNOMIA_OLLAMA_BASE_URL ?? "").replace(/\/v1\/?$/, "");
  const probes = new DependencyProbes(
    {
      langfuse: httpProbe(
        langfuse ? `${langfuse.host.replace(/\/+$/, "")}/api/public/health` : null,
      ),
      // The same address the composer calls; listing models uses no tokens.
      openai: httpProbe(
        process.env.OPENAI_API_KEY
          ? `${process.env.EUNOMIA_OPENAI_BASE_URL ?? "https://api.openai.com/v1"}/models`
          : null,
        {
          headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY ?? ""}` },
        },
      ),
      ollama: httpProbe(ollamaBase ? `${ollamaBase}/api/tags` : null),
      reviewQueue: async () => {
        if (!reviewOutbox) return { status: "not configured" };
        const { waiting, oldest, rejected } = await reviewOutbox.backlog();
        const setAside = rejected > 0 ? `${rejected} refused by Langfuse` : null;
        if (waiting === 0 && !setAside) return { status: "ok" };
        const parts = [waiting > 0 ? `${waiting} waiting since ${oldest}` : null, setAside];
        return { status: "degraded", detail: parts.filter(Boolean).join("; ") };
      },
      goalStore: goals.probe,
      qualityAlerts: async () => {
        const firing = alertGuard.onlineBlockedBy();
        return firing
          ? { status: "degraded", detail: `live models paused: ${firing.title}` }
          : { status: "ok" };
      },
    },
    Date.now,
    (name, error) =>
      app.log.warn({ err: error, probe: name }, "readiness: dependency probe failed"),
  );
  // Each store checked where it lives: its Postgres table, or its file.
  const auditStoreCheck =
    pool && policyAuditStore
      ? databaseStoreCheck(pool, policyAuditStore, "policy_audit", app.log)
      : policyAuditPath;
  const approvalStoreCheck =
    pool && approvalRepository
      ? databaseStoreCheck(pool, approvalRepository, "approvals", app.log)
      : approvalStorePath;
  const traceStoreCheck =
    pool && traceRepository
      ? databaseStoreCheck(pool, traceRepository, "traces", app.log)
      : traceStorePath;
  app.get("/ready", async (_request, reply) => {
    const result = await readiness(
      {
        auditStore: auditStoreCheck,
        approvalStore: approvalStoreCheck,
        traceStore: traceStoreCheck,
      },
      async () => {
        try {
          await getAvailableProducts.execute({}, { customerId: "readiness-probe" });
          return "ok";
        } catch (error) {
          // /ready is public: the real error goes to the log only.
          app.log.warn({ err: error }, "readiness: account data unavailable");
          return "unavailable: account data could not be read";
        }
      },
    );
    const dependencies = await probes.check();
    const lockLost = presence !== null && !presence.held();
    const answer = lockLost
      ? {
          ready: false,
          checks: {
            ...result.checks,
            serverLock: "unavailable: the API server lock is not held; retrying",
          },
        }
      : result;
    return reply.status(answer.ready ? 200 : 503).send({ ...answer, dependencies });
  });
  registerRoutes(
    app,
    services,
    chatRouteDeps,
    inboundRouteDeps,
    allowedCorsOrigins,
    options.inboundRouteConfig,
  );
  // Only where keys and receipts can be stored: no database, no public API.
  const keyLimitPerMinute = publicKeyLimitPerMinute();
  const publicStores =
    options.publicApi ??
    (pool
      ? {
          keys: new PostgresPlatformKeyStore(pool),
          publicConversations: new PostgresPublicConversationStore(pool),
          customerGrants: new PostgresCustomerGrantStore(pool),
        }
      : null);
  if (publicStores) {
    registerPublicApiRoutes(app, {
      ...inboundRouteDeps,
      ...publicStores,
      conversations,
      writes,
      ...(presence ? { serverLockHeld: () => presence.held() } : {}),
      keyLimiter: limiterFor({ maxPerWindow: keyLimitPerMinute, windowMs: 60_000 }, "platform_key"),
    });
  }
  registerFeedbackRoutes(app, feedbackService, services.traceService);
  const pack = domainPack(installationSettings().domain);
  // The safety floor's replies are the domain's own: a pack without them stops the start (fix 2).
  domainFloor(pack);
  // So is the router adapter it names (fix 5): an unknown name stops the start, not a turn.
  // Each router named in the pack or the platform's instance file must have an adapter (E04 G4).
  const routerErrors = installationRouterErrors(Object.keys(ROUTER_ADAPTERS));
  if (routerErrors.length > 0) {
    throw new Error(
      `The installation names an unknown router, so the server will not start:\n  - ${routerErrors.join("\n  - ")}`,
    );
  }
  installationRouter();
  // The savings goal is a domain feature: no goal routes where the domain has none (a council).
  if (pack.features.goals) {
    goals.registerRoutes(app, authenticateRequest);
  }
  // The Scenario Player's questions: developer view only, 404 wherever developer tools are off.
  registerDevQuestionRoutes(app, options.devTools ?? devToolsEnabled());
  // How the web app should look for this installation: its branding over the domain's defaults.
  registerInstallationRoutes(app);
  // What the server keeps about the signed-in customer: developer view only, like the questions.
  registerDevCustomerRecordRoutes(app, options.devTools ?? devToolsEnabled(), {
    goals: goals.reader,
    conversations,
    handoff,
  });
  // Labelling a played turn (roadmap 15a): developer view only, into the installation's own folder.
  registerDevLabelRoutes(app, options.devTools ?? devToolsEnabled(), {
    conversations,
    ...(options.labelStore ? { labels: options.labelStore } : {}),
  });
  // Which domain and platform this is and where each part comes from (roadmap 15): developer view only.
  registerDevInstallationRoutes(app, options.devTools ?? devToolsEnabled(), {
    probes: () => probes.check(),
    databaseUrl: pool ? (process.env.EUNOMIA_DATABASE_URL ?? null) : null,
  });
  registerProfileRoutes(app, options.devTools ?? devToolsEnabled());
  // Experiments the Scenario Player attaches runs to (roadmap 15a): developer view only.
  registerDevExperimentRoutes(app, options.devTools ?? devToolsEnabled(), {
    conversations,
    ...(options.labelStore ? { labels: options.labelStore } : {}),
  });
  // Rows from played turns (docs/scenario-player-loop.md, step 7): developer view only.
  registerDevRowRoutes(app, options.devTools ?? devToolsEnabled(), { conversations });
  // Error analysis: labellers' notes grouped into failure kinds (step 9), developer view only.
  registerDevErrorAnalysisRoutes(
    app,
    options.devTools ?? devToolsEnabled(),
    options.labelStore ? { labels: options.labelStore } : {},
  );
  // The Policy Studio: today's rules, read only, reviewers only (E04, issue #5). Served with
  // developer tools on or off, for the staff page /admin (E09, doc 23 item 9).
  registerDevPolicyRoutes(app, options.devTools ?? devToolsEnabled(), {
    platformKeyRoutes: () => platformKeyRoutes,
    keyLimitPerMinute,
  });
  // The Settings panel: the settings in force, read only, values never secrets (E09, doc 23 item 3).
  // Reviewers only; served with developer tools on or off, for the staff page /admin (item 9).
  registerDevSettingsRoutes(app, {
    databaseConfigured: pool !== null,
    // The value parsed at start above; policy-audit/ is only read, never changed.
    strictAuditOutcomes: policyAuditStrictOutcomes,
    strictAuditAllowed: POLICY_AUDIT_STRICT_POLICY.strictCompatibleOutcomes,
    customerTurnsPerMinute: Math.round(
      (customerRateLimit.maxPerWindow * 60_000) / customerRateLimit.windowMs,
    ),
    platformKeyCallsPerMinute: keyLimitPerMinute,
    spendGuardOn: spendGuard !== unguardedSpend,
    monthlyCeilingGbp: monthlyCeilingFromEnv(process.env),
    sharedState: {
      rateLimits: rateLimiter instanceof PostgresRateLimiter ? "postgres" : "memory",
      breakers: breakerStore,
      idempotentReplies:
        chatRouteDeps.idempotentReplies instanceof PostgresIdempotentReplies
          ? "postgres"
          : "memory",
      inboundReplayGuard:
        inboundRouteDeps.replayGuard instanceof PostgresInboundReplayGuard ? "postgres" : "memory",
    },
    openQuotaBreakers:
      breakers instanceof SharedBreakers ? () => breakers.openQuotaBreakers() : null,
    allowedOriginsCount: allowedCorsOrigins.length,
    release: releaseFromEnv(),
    onBreakerReadError: (error) =>
      app.log.warn({ err: error }, "settings panel: could not list open model quota breakers"),
  });
  // The partner and key list: the public API's own stores, read only, never a key's secret
  // or hash (E09, doc 23 item 4). No public API (no database) means no partners to list.
  // Reviewers only; served with developer tools on or off, for the staff page /admin (item 9).
  registerDevPartnersRoutes(
    app,
    publicStores ? { keys: publicStores.keys, customerGrants: publicStores.customerGrants } : null,
  );
  // The reviewer queue: approvals waiting for a decision and open challenges, read only,
  // reviewers only (E09, doc 23 item 5). Served with developer tools on or off, for the
  // staff page /admin (item 9; the owner's decision, 24 December 2026). It reads the same stores
  // as the approval and challenge services (Postgres with a database, else the record files).
  registerDevReviewQueueRoutes(app, {
    approvals,
    challenges: {
      // A reviewer's list is everyone's challenges (listScope); the customer id is not used.
      listAll: () => services.challengeService.listForUser({ customerId: "", role: "reviewer" }),
    },
  });
  registerAlertRoutes(app, {
    guard: alertGuard,
    secret: options.alertWebhookSecret ?? process.env.EUNOMIA_LANGFUSE_WEBHOOK_SECRET,
  });

  return app;
}

export function resolvePolicyAuditStrictOutcomes(
  optionValue?: Array<PolicyAuditRecord["outcome"]>,
  envValue?: string,
): Array<PolicyAuditRecord["outcome"]> {
  if (optionValue !== undefined) {
    return validateStrictOutcomes(optionValue, "BuildAppOptions.policyAuditStrictOutcomes");
  }

  if (envValue === undefined || envValue.trim() === "") {
    return [];
  }

  const allowed = new Set(POLICY_AUDIT_OUTCOMES);
  const rawValues = envValue
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);

  const unknownValues = rawValues.filter(
    (value) => !allowed.has(value as PolicyAuditRecord["outcome"]),
  );
  if (unknownValues.length > 0) {
    throw new Error(
      [
        "Invalid EUNOMIA_POLICY_AUDIT_STRICT_OUTCOMES values:",
        unknownValues.join(", "),
        `Allowed values: ${POLICY_AUDIT_OUTCOMES.join(", ")}`,
      ].join(" "),
    );
  }

  return validateStrictOutcomes(
    rawValues as Array<PolicyAuditRecord["outcome"]>,
    "EUNOMIA_POLICY_AUDIT_STRICT_OUTCOMES",
  );
}

function validateStrictOutcomes(
  outcomes: Array<PolicyAuditRecord["outcome"]>,
  source: string,
): Array<PolicyAuditRecord["outcome"]> {
  const strictCompatible = new Set(POLICY_AUDIT_STRICT_POLICY.strictCompatibleOutcomes);
  const disallowed = outcomes.filter((outcome) => !strictCompatible.has(outcome));
  if (disallowed.length > 0) {
    throw new Error(
      [
        `${source} includes outcomes that are not strict-compatible for ${POLICY_AUDIT_STRICT_POLICY.policyId}@${POLICY_AUDIT_STRICT_POLICY.version}:`,
        Array.from(new Set(disallowed)).join(", "),
        "Use only:",
        POLICY_AUDIT_STRICT_POLICY.strictCompatibleOutcomes.join(", "),
      ].join(" "),
    );
  }

  return Array.from(new Set(outcomes));
}

/** What the start needs from the built server: closing it, listening and its log. */
export interface StartableApp {
  close(): Promise<unknown>;
  listen(options: { port: number; host: string }): Promise<unknown>;
  log: GracefulStopOptions["log"];
}

/**
 * The parts the API's start is made of. Run as a program, server.ts passes the real ones
 * (`defaultStartDependencies`); server-start.test.ts passes stand-ins to prove the order.
 */
export interface StartDependencies {
  env: NodeJS.ProcessEnv;
  /** The database check of shared/installation-record.ts. */
  claim: (options: ClaimAtStartOptions) => Promise<void>;
  /** Builds the server; its stores create and upgrade their tables. */
  build: () => StartableApp;
  stopOnSignals: (options: GracefulStopOptions) => void;
  signals: GracefulStopOptions["signals"];
  exit: (code: number) => void;
  /** Where a refused start's message goes (standard error in the server). */
  reportFatal: (error: unknown) => void;
  log: ClaimAtStartOptions["log"];
}

export function defaultStartDependencies(): StartDependencies {
  return {
    env: process.env,
    claim: claimDatabaseAtStart,
    build: buildApp,
    stopOnSignals: stopGracefullyOnSignals,
    signals: process,
    exit: (code) => process.exit(code),
    reportFatal: (error) =>
      console.error(
        error instanceof InstallationMismatchError || error instanceof InstallationCheckStoppedError
          ? error.message
          : error,
      ),
    log: startUpLog,
  };
}

/**
 * The API's start, in order. A database belongs to one installation (E03, doc 24 gap G8): with
 * EUNOMIA_DATABASE_URL set, the check runs first, before `build`, whose stores create and
 * upgrade their tables, so another installation's database is never changed. If the check
 * refuses (another installation's database, or a problem waiting cannot fix), the server is
 * never built: the message is reported and the process exits with code 1. Without a database
 * address (file mode) there is nothing to check.
 */
export async function startServer(deps: StartDependencies = defaultStartDependencies()) {
  const databaseUrl = (deps.env.EUNOMIA_DATABASE_URL ?? "").trim();
  if (databaseUrl) {
    try {
      await deps.claim({ databaseUrl, env: deps.env, log: deps.log });
    } catch (error) {
      deps.reportFatal(error);
      deps.exit(1);
      return;
    }
  }
  const app = deps.build();
  // Close on SIGTERM (a platform's stop) or SIGINT (Ctrl+C), so the onClose steps run.
  deps.stopOnSignals({
    close: () => app.close(),
    exit: deps.exit,
    signals: deps.signals,
    log: app.log,
  });

  const port = Number(deps.env.PORT ?? DEFAULT_API_PORT);
  await app.listen({ port, host: "0.0.0.0" });
  app.log.info({}, `Eunomia API listening on :${port}`);
}

/**
 * The log for the steps before buildApp makes the server's own: one JSON line each, in the
 * server log's shape (level 30 is "info", 40 "warn"), so a log collector reads them alike.
 */
const startUpLog = {
  info: (fields: object, msg: string) => writeStartUpLine(30, fields, msg),
  warn: (fields: object, msg: string) => writeStartUpLine(40, fields, msg),
};

function writeStartUpLine(level: number, fields: object, msg: string): void {
  const plain = Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [
      key,
      value instanceof Error ? { type: value.name, message: value.message } : value,
    ]),
  );
  console.log(JSON.stringify({ level, time: Date.now(), pid: process.pid, ...plain, msg }));
}

const isEntrypoint = process.argv[1]
  ? import.meta.url === pathToFileURL(process.argv[1]).href
  : false;
if (isEntrypoint) {
  startServer().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
