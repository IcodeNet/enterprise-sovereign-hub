/**
 * The one way a customer turn runs, whichever door it came in by (web chat,
 * an inbound channel, the public API). Each route used to build its own
 * ports and its own run of the pipeline, so a rule added to one could miss
 * another: on 2026-11-08 the out-of-area reply and an installation's own FAQ
 * corpus reached web chat but not the inbound channel. A route now says only
 * what differs for it (its composer, its policy, its output check).
 */
import { randomUUID } from "node:crypto";
import { runPipeline } from "@eunomia/pipeline";
import { runAgent } from "../agent/eunomia-agent.js";
import { classifyIntent } from "../agent/intent-classifier.js";
import { domainPack, installationLocale, installationSettings } from "../domain/domain-pack.js";
import { outOfScopeReply } from "../domain/profiles.js";
import { installationToolBindings } from "../platform/tool-bindings.js";
import { precheckInput } from "../guardrails/guardrails.js";
import { realtimeEventBus } from "../realtime/event-bus.js";
import { recordSpend } from "../spend/record-spend.js";
import type { TurnRootSpan, TurnTelemetry } from "../trace/turn-telemetry.js";
import {
  abortableSleep,
  DEFAULT_TURN_DEADLINE_MS,
  failedTurnReply,
  startTurnDeadline,
  TURN_STEPS,
  turnTraceFinish,
  type ChatTurnContext,
  type ChatTurnDeps,
  type TurnRecord,
  type TurnReply,
} from "./chat-turn.js";

/**
 * The tools' context for one turn: who it is for, the turn's FAQ search, and
 * the platform's savings data when bound. The turn's deadline signal goes to
 * the savings data reads (E06 PR 3), so a turn that runs out of time stops
 * waiting on them instead of relying only on each request's 5-second limit.
 */
export function agentToolContext(
  ctx: Parameters<ChatTurnDeps["runAgent"]>[1],
  savings: ReturnType<typeof installationToolBindings>["savings"],
) {
  return {
    customerId: ctx.customerId,
    ...(ctx.faqSearch ? { faqSearch: ctx.faqSearch } : {}),
    ...(savings ? { savings: savings(ctx.customerId, ctx.signal) } : {}),
  };
}

/** The ports every door shares: the installation's rules and the turn's own machinery. */
export function sharedTurnPorts(): Pick<
  ChatTurnDeps,
  | "precheckInput"
  | "classifyIntent"
  | "domainPack"
  | "locale"
  | "outOfScopeReply"
  | "records"
  | "runAgent"
  | "publish"
  | "now"
  | "isoNow"
  | "newId"
  | "sleep"
> {
  const pack = domainPack(installationSettings().domain);
  // Fix 6: a savings platform's own system, when it binds its data reads; else the sample data.
  const { records, savings } = installationToolBindings(pack);
  return {
    precheckInput,
    classifyIntent,
    domainPack: pack,
    locale: installationLocale().locale,
    ...(records ? { records } : {}),
    outOfScopeReply: (customerId) => outOfScopeReply(customerId),
    runAgent: (message, ctx, classification) =>
      runAgent(message, agentToolContext(ctx, savings), classification, {
        previousIntent: ctx.previousIntent,
        previousMessage: ctx.previousMessage,
      }),
    publish: (event) => realtimeEventBus.publish(event),
    now: () => Date.now(),
    isoNow: () => new Date().toISOString(),
    newId: () => randomUUID(),
    sleep: abortableSleep,
  };
}

/** Runs the steps under the turn's deadline; call inside TurnTelemetry.inTurn. */
export async function runTurn(input: {
  ctx: ChatTurnContext;
  deps: ChatTurnDeps;
  telemetry: TurnTelemetry;
  root: TurnRootSpan;
  log: ChatTurnDeps["log"];
  deadlineMs?: number;
  finishMetadata?: Record<string, string>;
}): Promise<{ turnReply: TurnReply; records: readonly TurnRecord[] }> {
  const { ctx, deps, telemetry, root, log } = input;
  const deadline = startTurnDeadline(input.deadlineMs ?? DEFAULT_TURN_DEADLINE_MS);
  ctx.signal = deadline.signal;
  const pipeline = await runPipeline(TURN_STEPS, ctx, deps, {
    // Fail closed: a step that throws ends the turn with catalogue wording and an audit row.
    onFailure: (stepId, error, failedCtx) => failedTurnReply(failedCtx, stepId, error, deps),
    signal: deadline.signal,
    aroundStep: (step, run) =>
      telemetry.aroundStep({ id: step.id, position: step.position, input: step.ctx }, run),
  }).finally(deadline.clear);
  // serve-reply always halts, so running off the end of the list is a wiring bug: fail closed too.
  const turnReply =
    pipeline.kind === "completed"
      ? failedTurnReply(
          pipeline.ctx,
          "end-of-pipeline",
          new Error("turn pipeline completed without a reply"),
          deps,
        )
      : pipeline.reply;
  const finish = turnTraceFinish(turnReply);
  root.finish(finish.output, { ...finish.metadata, ...input.finishMetadata });
  await recordSpend(deps.spendGuard, pipeline.records, log);
  return { turnReply, records: pipeline.records };
}
