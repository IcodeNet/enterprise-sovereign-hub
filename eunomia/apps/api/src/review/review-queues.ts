/**
 * Human review and customer feedback as Langfuse annotation queues (roadmap
 * 17b, owner decisions 2026-11-04). A reviewer opens the queue in Langfuse
 * and sees the whole turn (everything the customer was shown, every step,
 * every tool call), then records a verdict next to the trace.
 *
 * Langfuse's API, checked on the local Langfuse 2026-11-04: a queue needs a
 * name and score configs (the verdicts a reviewer records); a categorical
 * config's options are unique {label, value} pairs; a queue item points at a
 * TRACE by its id (our trace id without dashes).
 */
import { assertOk, withRetry, type RetryOptions } from "../shared/retry.js";
import {
  LANGFUSE_ATTEMPT_TIMEOUT_MS,
  toOtelTraceId,
  type LangfuseConfig,
} from "../trace/langfuse-sink.js";

export type QueueKind = "review" | "feedback" | "flagged";

interface QueueDefinition {
  name: string;
  description: string;
  scoreConfig: { name: string; description: string; options: string[] };
}

export const QUEUES: Record<QueueKind, QueueDefinition> = {
  review: {
    name: "Human review requests",
    description:
      "Turns a customer asked a person to check. Record a verdict; a confirmed wrong answer becomes an eval case.",
    scoreConfig: {
      name: "review_verdict",
      description: "The reviewer's verdict on the answer the customer challenged.",
      options: ["correct", "wrong_figure", "wrong_claim", "unclear", "advice_risk"],
    },
  },
  feedback: {
    name: "Customer feedback",
    description:
      "Every thumbs-down and a 10% sample of thumbs-up. Record whether the customer was right.",
    scoreConfig: {
      name: "feedback_triage",
      description: "Whether the customer's thumbs up or down was right about the answer.",
      options: ["customer_right", "customer_wrong", "needs_fix"],
    },
  },
  flagged: {
    name: "Flagged live turns",
    description:
      "Live turns that were stopped, failed, handed to a person, or where a live model fell back (docs/scenario-player-loop.md, step 11). Give the same four-class verdict as the Scenario Player, and in the comment the first thing that went wrong.",
    scoreConfig: {
      name: "label_verdict",
      description: "A person's verdict on the turn, in the four classes the Scenario Player uses.",
      options: ["answered_fully", "partially_answered", "not_covered", "wrong"],
    },
  },
};

/** A score on a turn's trace; `id` makes a re-send update the same score instead of adding one. */
export interface TraceScore {
  id: string;
  traceId: string;
  name: string;
  /** A number for BOOLEAN and NUMERIC scores; the category's label for CATEGORICAL. */
  value: number | string;
  dataType: "BOOLEAN" | "NUMERIC" | "CATEGORICAL";
  comment?: string;
}

export interface ReviewQueues {
  /** Adds a turn's trace to a queue; throws when Langfuse cannot be reached or refuses. */
  addTrace(kind: QueueKind, traceId: string): Promise<void>;
  /** Writes (or rewrites) a score on a turn's trace; throws on failure. */
  addScore(score: TraceScore): Promise<void>;
}

type Fetch = typeof fetch;

export class LangfuseReviewQueues implements ReviewQueues {
  private queueIds: Partial<Record<QueueKind, string>> = {};

  public constructor(
    private readonly config: Pick<LangfuseConfig, "host" | "publicKey" | "secretKey">,
    private readonly fetchImpl: Fetch = fetch,
    private readonly retry: RetryOptions = { attempts: 3, baseDelayMs: 500 },
  ) {}

  /**
   * One Langfuse call, retried a few times while trying again can help
   * (shared/retry.ts). A rejected request (4xx) fails at once, so the outbox
   * can set it aside instead of sending it forever.
   */
  private async call(path: string, init: { method: string; body?: unknown } = { method: "GET" }) {
    return withRetry(async () => {
      const response = await this.fetchImpl(`${this.config.host.replace(/\/+$/, "")}${path}`, {
        method: init.method,
        headers: {
          authorization: `Basic ${Buffer.from(`${this.config.publicKey}:${this.config.secretKey}`).toString("base64")}`,
          "content-type": "application/json",
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(LANGFUSE_ATTEMPT_TIMEOUT_MS),
      });
      assertOk(response, `Langfuse ${init.method} ${path}`);
      return (await response.json()) as unknown;
    }, this.retry);
  }

  private async listByName(path: string): Promise<Map<string, string>> {
    const body = (await this.call(`${path}?limit=100`)) as {
      data?: Array<{ id: string; name: string }>;
    };
    return new Map((body.data ?? []).map((item) => [item.name, item.id]));
  }

  /**
   * Creates the score config and the queue for a kind when missing, found by
   * name, so running it again changes nothing. Returns the queue id.
   */
  public async ensure(kind: QueueKind): Promise<string> {
    const cached = this.queueIds[kind];
    if (cached) return cached;
    const definition = QUEUES[kind];
    const queues = await this.listByName("/api/public/annotation-queues");
    let queueId = queues.get(definition.name);
    if (!queueId) {
      const configs = await this.listByName("/api/public/score-configs");
      let configId = configs.get(definition.scoreConfig.name);
      if (!configId) {
        const created = (await this.call("/api/public/score-configs", {
          method: "POST",
          body: {
            name: definition.scoreConfig.name,
            description: definition.scoreConfig.description,
            dataType: "CATEGORICAL",
            categories: definition.scoreConfig.options.map((label, value) => ({ label, value })),
          },
        })) as { id: string };
        configId = created.id;
      }
      const created = (await this.call("/api/public/annotation-queues", {
        method: "POST",
        body: {
          name: definition.name,
          description: definition.description,
          scoreConfigIds: [configId],
        },
      })) as { id: string };
      queueId = created.id;
    }
    this.queueIds[kind] = queueId;
    return queueId;
  }

  public async addScore(score: TraceScore): Promise<void> {
    await this.call("/api/public/scores", {
      method: "POST",
      body: { ...score, traceId: toOtelTraceId(score.traceId) },
    });
  }

  public async addTrace(kind: QueueKind, traceId: string): Promise<void> {
    const queueId = await this.ensure(kind);
    await this.call(`/api/public/annotation-queues/${encodeURIComponent(queueId)}/items`, {
      method: "POST",
      body: { objectId: toOtelTraceId(traceId), objectType: "TRACE" },
    });
  }
}
