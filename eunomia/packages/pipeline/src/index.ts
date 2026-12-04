/**
 * The turn pipeline core: a declared list of steps over a typed context, run
 * by one small runner. Steps never import frameworks or services; everything
 * swappable reaches them as dependencies (ports). This package imports nothing
 * either, so the same steps can later run under an orchestration framework
 * through a thin adapter.
 *
 * Every step returns an explicit result (continue, halt or suspend) instead of
 * calling `next()`: a forgotten or doubled `next()` is a known bug class in
 * onion middleware, and an explicit result is easier to audit. The one
 * wrap-around layer is the runner's envelope: it times and reports every step,
 * and turns any error or malformed result into the caller's safe reply.
 */

/**
 * `records` are what a step did (timings, model calls), returned rather than
 * written into shared state; the runner collects them in order.
 */
export type StepResult<C, R, E = never> =
  | { kind: "continue"; ctx: C; records?: readonly E[] }
  /** Stop here and answer with this reply, e.g. input blocked or policy denied. */
  | { kind: "halt"; reason: string; reply: R; records?: readonly E[] }
  /** Stop and wait for a person, e.g. a reviewer approving an action. */
  | { kind: "suspend"; pendingActionId: string; reply: R; records?: readonly E[] };

export interface Step<C, D, R, E = never> {
  id: string;
  run(ctx: C, deps: D): Promise<StepResult<C, R, E>>;
}

/**
 * Any step the runner can run. Order safety lives in the builder
 * (`pipeline().andThen(...)`); at run time the runner checks every result.
 */
export interface RunnableStep<D, R, E = never> {
  id: string;
  run: (ctx: never, deps: D) => Promise<StepResult<unknown, R, E>>;
}

export interface StepRecord {
  stepId: string;
  status: "continued" | "halted" | "suspended" | "failed";
  durationMs: number;
  reason?: string;
}

/** Every outcome carries the records the steps returned, in order. */
export type PipelineOutcome<C, R, E = never> = { records: E[] } & (
  | { kind: "completed"; ctx: C; trail: StepRecord[] }
  | { kind: "halted"; stepId: string; reason: string; reply: R; ctx: C; trail: StepRecord[] }
  | {
      kind: "suspended";
      stepId: string;
      pendingActionId: string;
      reply: R;
      ctx: C;
      trail: StepRecord[];
    }
  /** A step threw or returned something malformed; `reply` is the caller's safe reply. */
  | { kind: "failed"; stepId: string; error: unknown; reply: R; ctx: C; trail: StepRecord[] }
);

export interface PipelineObserver<C> {
  stepStarted?(stepId: string, ctx: C): void;
  stepFinished?(record: StepRecord): void;
}

export interface PipelineOptions<C, R, E = never> {
  /**
   * Required, so no pipeline can be run without a safe answer for when a step
   * fails. Gets the records gathered before the failure, for the audit trail.
   */
  onFailure(stepId: string, error: unknown, ctx: C, records: readonly E[]): R;
  clock?: { now(): number };
  observer?: PipelineObserver<C>;
  /**
   * The turn's deadline. Once it aborts, no further step starts, and a step
   * still running is abandoned even if it ignores the signal; the turn fails
   * with the signal's reason.
   */
  signal?: AbortSignal;
  /**
   * Wraps each step's run, e.g. in a tracing span. `position` counts from 1,
   * so a trace can number steps (01, 02, ...) in the order they ran. It must call
   * `run` once and return its result unchanged; whatever it returns is still
   * checked like any step result.
   */
  aroundStep?: (
    step: { id: string; position: number; ctx: C },
    run: () => Promise<unknown>,
  ) => Promise<unknown>;
}

/** Settles with the step, or rejects with the signal's reason if the deadline passes first. */
function raceDeadline<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function isStepResult(value: unknown): value is StepResult<unknown, unknown> {
  if (value === null || typeof value !== "object") return false;
  const kind = (value as { kind?: unknown }).kind;
  return kind === "continue" || kind === "halt" || kind === "suspend";
}

export async function runPipeline<C, D, R, E = never>(
  // The context type comes from `initial`, never from a step: steps are checked by the builder.
  steps: readonly (Step<NoInfer<C>, D, R, E> | RunnableStep<D, R, E>)[],
  initial: C,
  deps: D,
  options: PipelineOptions<C, R, E>,
): Promise<PipelineOutcome<C, R, E>> {
  const clock = options.clock ?? Date;
  const trail: StepRecord[] = [];
  const records: E[] = [];
  let ctx = initial;

  const finish = (record: StepRecord) => {
    trail.push(record);
    options.observer?.stepFinished?.(record);
  };

  for (const [index, step] of steps.entries()) {
    options.observer?.stepStarted?.(step.id, ctx);
    const startedAt = clock.now();
    let result: StepResult<C, R, E>;
    try {
      if (options.signal?.aborted) throw options.signal.reason;
      const stepCtx = ctx;
      const run = () => (step as RunnableStep<D, R, E>).run(stepCtx as never, deps);
      const work = options.aroundStep
        ? options.aroundStep({ id: step.id, position: index + 1, ctx: stepCtx }, run)
        : run();
      const returned: unknown = await raceDeadline(work, options.signal);
      if (!isStepResult(returned)) throw new Error(`step "${step.id}" returned no valid result`);
      result = returned as StepResult<C, R, E>;
    } catch (error) {
      finish({ stepId: step.id, status: "failed", durationMs: clock.now() - startedAt });
      return {
        kind: "failed",
        stepId: step.id,
        error,
        reply: options.onFailure(step.id, error, ctx, records),
        ctx,
        trail,
        records,
      };
    }
    const durationMs = clock.now() - startedAt;
    if (result.records) records.push(...result.records);

    if (result.kind === "halt") {
      finish({ stepId: step.id, status: "halted", durationMs, reason: result.reason });
      return {
        kind: "halted",
        stepId: step.id,
        reason: result.reason,
        reply: result.reply,
        ctx,
        trail,
        records,
      };
    }
    if (result.kind === "suspend") {
      finish({ stepId: step.id, status: "suspended", durationMs });
      return {
        kind: "suspended",
        stepId: step.id,
        pendingActionId: result.pendingActionId,
        reply: result.reply,
        ctx,
        trail,
        records,
      };
    }
    finish({ stepId: step.id, status: "continued", durationMs });
    ctx = result.ctx;
  }
  return { kind: "completed", ctx, trail, records };
}

/** Checks a step list once, when it is declared: ids must be unique, so traces and slices are unambiguous. */
export function definePipeline<S extends { id: string }>(steps: S[]): readonly S[] {
  const seen = new Set<string>();
  for (const step of steps) {
    if (seen.has(step.id)) throw new Error(`duplicate step id "${step.id}"`);
    seen.add(step.id);
  }
  return Object.freeze([...steps]);
}

/** The steps from `fromId` to `toId` inclusive, for testing a group of steps on its own. */
export function stepsBetween<S extends { id: string }>(
  steps: readonly S[],
  fromId: string,
  toId: string,
): readonly S[] {
  const indexOf = (id: string) => {
    const index = steps.findIndex((step) => step.id === id);
    if (index === -1) throw new Error(`unknown step id "${id}"`);
    return index;
  };
  const from = indexOf(fromId);
  const to = indexOf(toId);
  if (from > to) throw new Error(`"${fromId}" comes after "${toId}"`);
  return steps.slice(from, to + 1);
}

export interface Verdict {
  passed: boolean;
  category: string;
  reason: string;
}

/**
 * One checking contract for both places a reply is judged: live, before the
 * customer sees it (an output-verifier step), and offline in evals (a grader).
 * A deterministic grader, an LLM judge and a human reviewer all fit it.
 */
export interface Verifier<E> {
  id: string;
  kind: "deterministic" | "llm-judge" | "human";
  check(reply: string, evidence: E): Promise<Verdict>;
}

export interface VerifierVerdict extends Verdict {
  verifierId: string;
  kind: Verifier<unknown>["kind"];
}

/**
 * Runs every verifier. Fails closed: a verifier that crashes counts as a
 * failure, and an empty verifier list fails, because a check that checks
 * nothing must never let a reply through.
 */
export async function verifyAll<E>(
  verifiers: readonly Verifier<E>[],
  reply: string,
  evidence: E,
): Promise<{ passed: boolean; verdicts: VerifierVerdict[] }> {
  const verdicts = await Promise.all(
    verifiers.map(async (verifier): Promise<VerifierVerdict> => {
      try {
        const verdict = await verifier.check(reply, evidence);
        return { verifierId: verifier.id, kind: verifier.kind, ...verdict };
      } catch (error) {
        return {
          verifierId: verifier.id,
          kind: verifier.kind,
          passed: false,
          category: "verifier_error",
          reason: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );
  return { passed: verdicts.length > 0 && verdicts.every((v) => v.passed), verdicts };
}

/**
 * A step with its own input and output context types (design review
 * section 1). `run` is a function property, not a method, so TypeScript
 * checks its parameter strictly: a step that needs more than the previous
 * steps produced cannot be added after them.
 */
export interface TypedStep<In, Out, D, R, E = never> {
  id: string;
  run: (ctx: In, deps: D) => Promise<StepResult<Out, R, E>>;
}

/** Builds a step list in order; `.andThen` only accepts a step whose input matches what came before. */
export interface PipelineBuilder<Current, D, R, E = never> {
  /** Named andThen, not then: an object with `then` would be mistaken for a Promise. */
  andThen<Out>(step: TypedStep<Current, Out, D, R, E>): PipelineBuilder<Out, D, R, E>;
  /** The checked list, ready for runPipeline. Duplicate ids are rejected. */
  steps(): readonly RunnableStep<D, R, E>[];
}

function builder<Current, D, R, E>(
  collected: TypedStep<unknown, unknown, D, R, E>[],
): PipelineBuilder<Current, D, R, E> {
  return {
    andThen<Out>(step: TypedStep<Current, Out, D, R, E>) {
      return builder<Out, D, R, E>([
        ...collected,
        step as unknown as TypedStep<unknown, unknown, D, R, E>,
      ]);
    },
    steps() {
      // Types were checked step by step above; at run time every step sees the growing context.
      return definePipeline(collected as unknown as RunnableStep<D, R, E>[]);
    },
  };
}

export function pipeline<Start, D, R, E = never>(): PipelineBuilder<Start, D, R, E> {
  return builder<Start, D, R, E>([]);
}
