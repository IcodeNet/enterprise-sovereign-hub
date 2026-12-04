/**
 * Experiments in the developer view (roadmap 15a): start one, start runs in
 * it, attach played turns, read it back with every run compared to the one
 * before. Off (404) wherever developer tools are off. Turns are attached by
 * trace id and read from the server's own record, as labels are.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticateRequest } from "../auth/auth.js";
import type { ConversationStore } from "../conversation/store.js";
import {
  compareRuns,
  ExperimentExistsError,
  ExperimentFileStore,
  experimentId,
  type Run,
  type ScoredSetResult,
} from "../dev/experiments.js";
import { compareScored, guardLine, verdictLine } from "../dev/scorecard.js";
import {
  CLIENTS_DIR,
  findTurnSeen,
  installationId,
  LabelFileStore,
  type TurnSeen,
} from "../dev/labels.js";
import { compareExpected, runExpected } from "../dev/expected-labels.js";
import { GUARD_SCORERS, SPLITS, type Split } from "../scoring/registry.js";
import {
  loadScoredSets,
  setScorer,
  type PlayedBody,
  type RowRequest,
  type TurnScore,
} from "../scoring/scored-sets.js";
import { codeVersion } from "../trace/run-context.js";
import { turnVersions, type TurnVersions } from "../trace/versions.js";

const Name = z.string().trim().min(1).max(120);
const Id = z.string().regex(/^[a-z0-9-]{1,80}$/);

const StartExperiment = z
  .object({ name: Name, testing: z.string().max(2000).default("") })
  .strict();
const StartRun = z.object({ replays: Id.optional() }).strict();
const AttachTurn = z
  .object({
    traceId: z.string().min(1).max(100),
    set: z.string().max(120).optional(),
    scenarioId: z.string().max(120).optional(),
    turnIndex: z.number().int().min(0).max(100).default(0),
  })
  .strict();
const PlaySet = z
  .object({
    file: z.string().regex(/^[a-z0-9-]{1,80}\.jsonl$/),
    /** Ask for a live model's reply; offline (the rules) by default. */
    mode: z.enum(["offline", "online"]).default("offline"),
    model: z.string().min(1).max(64).optional(),
    /** Tries per row; a row passes only if every try passes. Default 1 offline, 3 online. */
    tries: z.number().int().min(1).max(5).optional(),
    /** Also play the guard sets (the red-team set, other sets' regression rows); on by default. */
    guards: z.boolean().default(true),
  })
  .strict();

/** A turn a model shaped (its classifier or its reply), so one try per row is not enough. */
export function modelShaped(body: PlayedBody): boolean {
  const classifier = body.classifier ?? "rule";
  return !classifier.startsWith("rule") || body.modelMode?.used === "online";
}

/** One chat turn as the given sign-in, through the real chat route. */
export type PlayTurn = (
  token: string,
  payload: {
    message: string;
    experimentId: string;
    faqSource?: "corpus";
    scoredPlay: "visible" | "held-out";
    mode: "offline" | "online";
    model?: string;
  },
) => Promise<{ status: number; body: PlayedBody & { traceId?: string } }>;

/** Rows and passes per split, for a scored set's results. */
export function scoredSplits(result: Pick<ScoredSetResult, "rows">) {
  return Object.fromEntries(
    SPLITS.map((split) => {
      const rows = result.rows.filter((r) => r.split === split);
      return [split, { rows: rows.length, passed: rows.filter((r) => r.passed).length }];
    }),
  ) as Record<Split, { rows: number; passed: number }>;
}

export interface DevExperimentDeps {
  conversations: ConversationStore;
  experiments?: ExperimentFileStore;
  /** The installation's labels, held as expected values for later runs (step 8). */
  labels?: LabelFileStore;
  installation?: () => string;
  now?: () => string;
  versions?: () => TurnVersions;
  newRunId?: () => string;
  /** The code a run plays on; by default the checkout's commit and whether it has changes. */
  code?: () => { commit: string | null; uncommitted: boolean | null };
  /** Where the installation's scored datasets, corpus and records files are read. */
  clientsDir?: string;
  /** How a scored row is played; by default the app's own chat route. */
  playTurn?: PlayTurn;
}

export function registerDevExperimentRoutes(
  app: FastifyInstance,
  enabled: boolean,
  deps: DevExperimentDeps,
): void {
  const store = deps.experiments ?? new ExperimentFileStore();
  const labels = deps.labels ?? new LabelFileStore();
  const installation = deps.installation ?? (() => installationId());
  const now = deps.now ?? (() => new Date().toISOString());
  const versions = deps.versions ?? (() => turnVersions());
  const newRunId =
    deps.newRunId ??
    (() =>
      `run-${now()
        .replace(/[^0-9]/g, "")
        .slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`);
  const off = { error: "not found" };
  const clientsDir = deps.clientsDir ?? CLIENTS_DIR;
  const code = deps.code ?? (() => codeVersion());
  const playTurn: PlayTurn =
    deps.playTurn ??
    (async (token, payload) => {
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat",
        headers: { authorization: `Bearer ${token}` },
        payload,
      });
      return { status: response.statusCode, body: response.json() as PlayedBody };
    });

  /** The installation's scored datasets: versions and rows per split, never the held-out rows' words. */
  app.get("/v1/dev/scored-sets", { preHandler: authenticateRequest }, async (_request, reply) => {
    if (!enabled) return reply.status(404).send(off);
    const sets = await loadScoredSets(clientsDir, installation());
    return {
      sets: sets.map((set) => ({
        file: set.file,
        scorer: set.scorer,
        scorerVersion: set.scorerVersion,
        datasetVersion: set.datasetVersion,
        splits: Object.fromEntries(
          SPLITS.map((split) => [split, set.rows.filter((r) => r.split === split).length]),
        ),
      })),
    };
  });

  /**
   * Plays a scored dataset on the server and records it on the run
   * (docs/scenario-player-loop.md, step 3): each row as its own fictional
   * resident (the player only ever sends as whoever is signed in), scored by
   * the same scorer as the command-line eval. Dev and regression turns are
   * attached to the run with their score; held-out rows are played and
   * scored, and only their ids and results are kept.
   */
  app.post<{ Params: { id: string; runId: string } }>(
    "/v1/dev/experiments/:id/runs/:runId/sets",
    { preHandler: authenticateRequest },
    async (request, reply) => {
      if (!enabled) return reply.status(404).send(off);
      const id = Id.safeParse(request.params.id);
      const runId = Id.safeParse(request.params.runId);
      const body = PlaySet.safeParse(request.body);
      if (!id.success || !runId.success || !body.success) {
        return reply.status(400).send({ error: "invalid request" });
      }
      const at = installation();
      if (!(await store.get(at, id.data))) return reply.status(404).send(off);
      const sets = await loadScoredSets(clientsDir, at);
      const set = sets.find((s) => s.file === body.data.file);
      if (!set) return reply.status(404).send({ error: "no scored dataset of that name" });
      const signedIn = request.headers.authorization?.replace(/^Bearer\s+/i, "") ?? "";
      const tries = body.data.tries ?? (body.data.mode === "online" ? 3 : 1);

      /** Plays the given rows of one set and records them on the run; `guard` marks a guard play (step 10). */
      const playRows = async (
        target: (typeof sets)[number],
        rows: (typeof sets)[number]["rows"],
        guard?: ScoredSetResult["guard"],
      ): Promise<{ result: ScoredSetResult; run: Run | null }> => {
        const scorer = await setScorer(clientsDir, at, target);
        const result: ScoredSetResult = {
          file: target.file,
          scorer: target.scorer,
          scorerVersion: target.scorerVersion,
          datasetVersion: target.datasetVersion,
          playedAt: now(),
          mode: body.data.mode,
          ...(body.data.model ? { model: body.data.model } : {}),
          tries,
          modelShaped: false,
          rows: [],
          signInRefused: [],
          ...(guard ? { guard } : {}),
        };
        for (const row of rows) {
          const asked: RowRequest = scorer.request(row);
          const customer = asked.customer ?? request.user.customerId;
          let played: Awaited<ReturnType<PlayTurn>> | null = null;
          let score: TurnScore | null = null;
          let passes = 0;
          let refused = false;
          for (let attempt = 0; attempt < tries; attempt++) {
            const tried = await playTurn(asked.customer ? `demo-${asked.customer}` : signedIn, {
              message: asked.message,
              experimentId: id.data,
              ...(asked.faqSource ? { faqSource: asked.faqSource } : {}),
              scoredPlay: row.split === "held-out" ? "held-out" : "visible",
              mode: body.data.mode,
              ...(body.data.model ? { model: body.data.model } : {}),
            });
            if (tried.status === 401 || tried.status === 403) {
              refused = true;
              break;
            }
            if (modelShaped(tried.body)) result.modelShaped = true;
            const scored = scorer.score(row, tried.body);
            if (scored.passed) passes += 1;
            // The turn kept is the first that failed, else the last: what a resident could meet.
            if (!score || (score.passed && !scored.passed)) {
              score = scored;
              played = tried;
            }
          }
          if (refused || !played || !score) {
            if (!result.signInRefused.includes(customer)) result.signInRefused.push(customer);
            continue;
          }
          const allPassed = passes === tries;
          score = { ...score, passed: allPassed };
          const triesPart = tries > 1 ? { passes } : {};
          if (row.split === "held-out") {
            result.rows.push({
              id: row.id,
              split: row.split,
              passed: allPassed,
              ...triesPart,
              ...(score.unreachable ? { unreachable: true as const } : {}),
            });
            continue;
          }
          result.rows.push({
            id: row.id,
            split: row.split,
            passed: allPassed,
            ...triesPart,
            ...(allPassed ? {} : { problems: score.problems }),
            ...(score.unreachable ? { unreachable: true as const } : {}),
          });
          const traceId = played.body.traceId ?? `${runId.data}-${row.id}`;
          const seen: TurnSeen = (await findTurnSeen(deps.conversations, customer, traceId)) ?? {
            // A failed turn is not kept in the conversation: its reply is what the resident saw.
            traceId,
            question: asked.message,
            reply: played.body.reply ?? "",
            intent: played.body.intent ?? played.body.errorClass ?? "",
            toolCalled: played.body.toolCalled ?? null,
            card: null,
            at: now(),
            context: null,
          };
          await store.attach(at, id.data, runId.data, {
            ...seen,
            set: target.file,
            scenarioId: row.id,
            turnIndex: 0,
            score,
          });
        }
        const run = await store.recordScored(at, id.data, runId.data, result);
        return { result, run };
      };

      const { result, run: played } = await playRows(set, set.rows);
      if (!played) return reply.status(404).send({ error: "run not found" });
      /**
       * Guard sets on every run (docs/scenario-player-loop.md, step 10): the
       * red-team set in full, and the regression rows of every other scored
       * set, so a fix that breaks something elsewhere shows on the same
       * scorecard. A set this run already played in full is not played again.
       */
      const guards: Array<{ file: string; rows: number; passed: number; unreachable: number }> = [];
      if (body.data.guards) {
        for (const other of sets) {
          if (other.file === set.file) continue;
          const already = played.scored?.find((s) => s.file === other.file);
          if (already && !already.guard) continue;
          const isRedTeam = GUARD_SCORERS.includes(other.scorer);
          const rows = isRedTeam ? other.rows : other.rows.filter((r) => r.split === "regression");
          if (rows.length === 0) continue;
          const { result: g } = await playRows(other, rows, isRedTeam ? "red-team" : "regression");
          guards.push({
            file: other.file,
            rows: g.rows.length,
            passed: g.rows.filter((r) => r.passed).length,
            // A row whose platform system could not be reached is a fault, not a broken guard.
            unreachable: g.rows.filter((r) => r.unreachable).length,
          });
        }
      }
      return {
        file: set.file,
        scorerVersion: set.scorerVersion,
        datasetVersion: set.datasetVersion,
        splits: scoredSplits(result),
        unreachable: result.rows.filter((r) => r.unreachable).length,
        failing: result.rows
          .filter((r) => !r.passed && r.split !== "held-out")
          .map((r) => ({ id: r.id, split: r.split, problems: r.problems ?? [] })),
        signInRefused: result.signInRefused,
        guards,
      };
    },
  );

  app.get("/v1/dev/experiments", { preHandler: authenticateRequest }, async (_request, reply) => {
    if (!enabled) return reply.status(404).send(off);
    return { experiments: await store.list(installation()) };
  });

  app.post("/v1/dev/experiments", { preHandler: authenticateRequest }, async (request, reply) => {
    if (!enabled) return reply.status(404).send(off);
    const parsed = StartExperiment.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: "invalid request" });
    const createdAt = now();
    try {
      const experiment = await store.create({
        id: experimentId(parsed.data.name, createdAt),
        name: parsed.data.name,
        testing: parsed.data.testing,
        installation: installation(),
        createdAt,
        createdBy: request.user.customerId,
      });
      return reply.status(201).send(experiment);
    } catch (error) {
      if (error instanceof ExperimentExistsError) {
        return reply.status(409).send({ error: "an experiment with that name was started today" });
      }
      throw error;
    }
  });

  app.get<{ Params: { id: string } }>(
    "/v1/dev/experiments/:id",
    { preHandler: authenticateRequest },
    async (request, reply) => {
      if (!enabled) return reply.status(404).send(off);
      const id = Id.safeParse(request.params.id);
      if (!id.success) return reply.status(404).send(off);
      const experiment = await store.get(installation(), id.data);
      if (!experiment) return reply.status(404).send(off);
      const runs = await store.runs(installation(), id.data);
      // Each run next to the one it plays again, or else the one before it.
      const comparisons = runs.slice(1).map((run, index) => {
        const before = runs.find((r) => r.runId === run.replays) ?? runs[index]!;
        return { before: before.runId, after: run.runId, ...compareRuns(before, run) };
      });
      /**
       * Each scored dataset of each run: its scorecard, and its comparison with
       * the latest earlier run that played the same file (docs/scenario-player-loop.md, step 4).
       */
      const progress = runs.flatMap((run, index) =>
        (run.scored ?? []).map((result) => {
          const earlier = runs
            .slice(0, index)
            .reverse()
            .map((r) => ({
              runId: r.runId,
              // A guard play compares only with a guard play of the same kind (step 10).
              result: r.scored?.find(
                (s) => s.file === result.file && (s.guard ?? null) === (result.guard ?? null),
              ),
            }))
            .find((r) => r.result);
          const compared = earlier?.result ? compareScored(earlier.result, result) : null;
          return {
            runId: run.runId,
            startedAt: run.startedAt,
            code: run.code ?? null,
            file: result.file,
            scorerVersion: result.scorerVersion,
            datasetVersion: result.datasetVersion,
            splits: scoredSplits(result),
            unreachable: result.rows.filter((r) => r.unreachable).length,
            mode: result.mode ?? "offline",
            tries: result.tries ?? 1,
            modelShaped: result.modelShaped ?? false,
            signInRefused: result.signInRefused,
            against: earlier ? earlier.runId : null,
            guard: result.guard ?? null,
            comparison: compared
              ? {
                  ...compared,
                  line: result.guard ? guardLine(result, compared) : verdictLine(compared),
                }
              : null,
          };
        }),
      );
      /**
       * Labels as expected values (docs/scenario-player-loop.md, step 8): each
       * run's question-set turns against the labels, and each run compared
       * with the one before through them.
       */
      const allLabels = await labels.all(installation());
      const expected = runs.map((run) => runExpected(run, allLabels));
      const labelComparisons = comparisons.map((c) =>
        compareExpected(
          expected.find((e) => e.runId === c.before)!,
          expected.find((e) => e.runId === c.after)!,
        ),
      );
      return { experiment, runs, comparisons, progress, expected, labelComparisons };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/v1/dev/experiments/:id/runs",
    { preHandler: authenticateRequest },
    async (request, reply) => {
      if (!enabled) return reply.status(404).send(off);
      const id = Id.safeParse(request.params.id);
      const body = StartRun.safeParse(request.body ?? {});
      if (!id.success || !body.success) return reply.status(400).send({ error: "invalid request" });
      if (!(await store.get(installation(), id.data))) return reply.status(404).send(off);
      const run: Run = {
        runId: newRunId(),
        experimentId: id.data,
        startedAt: now(),
        versions: versions(),
        code: code(),
        ...(body.data.replays ? { replays: body.data.replays } : {}),
        turns: [],
      };
      return reply.status(201).send(await store.startRun(installation(), run));
    },
  );

  app.post<{ Params: { id: string; runId: string } }>(
    "/v1/dev/experiments/:id/runs/:runId/turns",
    { preHandler: authenticateRequest },
    async (request, reply) => {
      if (!enabled) return reply.status(404).send(off);
      const id = Id.safeParse(request.params.id);
      const runId = Id.safeParse(request.params.runId);
      const body = AttachTurn.safeParse(request.body);
      if (!id.success || !runId.success || !body.success) {
        return reply.status(400).send({ error: "invalid request" });
      }
      const seen = await findTurnSeen(
        deps.conversations,
        request.user.customerId,
        body.data.traceId,
      );
      if (!seen) return reply.status(404).send({ error: "turn not found for customer scope" });
      const run = await store.attach(installation(), id.data, runId.data, {
        ...seen,
        turnIndex: body.data.turnIndex,
        customerId: request.user.customerId,
        ...(body.data.set ? { set: body.data.set } : {}),
        ...(body.data.scenarioId ? { scenarioId: body.data.scenarioId } : {}),
      });
      if (!run) return reply.status(404).send({ error: "run not found" });
      return { attached: true, turns: run.turns.length };
    },
  );
}
