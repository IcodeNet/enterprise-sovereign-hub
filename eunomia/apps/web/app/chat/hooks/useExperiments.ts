import { useCallback, useEffect, useState } from "react";
import { authHeaders, ROUTES } from "../model/api";
import type { PlayProgressView } from "../model/play-progress";
import type {
  ComparisonView,
  ExperimentView,
  LabelComparisonView,
  ProgressView,
  RunExpectedView,
  RunView,
  ScoredSetView,
} from "../model/scenario-player";

const json = (token: string) => authHeaders(token, { "Content-Type": "application/json" });

async function call<T>(token: string, path: string, body?: object): Promise<T> {
  const response = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? json(token) : authHeaders(token),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as T;
}

/**
 * The developer view's experiments (roadmap 15a): the list, starting one,
 * starting a run, attaching a played turn and reading an experiment back
 * with its runs compared. Read only while the Scenario Player is open.
 */
export function useExperiments(token: string, enabled: boolean) {
  const [experiments, setExperiments] = useState<ExperimentView[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      const listed = await call<{ experiments: ExperimentView[] }>(token, ROUTES.devExperiments);
      setExperiments(listed.experiments);
      setError(null);
    } catch {
      setError("The experiments could not be read.");
    }
  }, [token]);

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  const start = useCallback(
    async (name: string, testing: string) => {
      const experiment = await call<ExperimentView>(token, ROUTES.devExperiments, {
        name,
        testing,
      });
      await refresh();
      return experiment;
    },
    [token, refresh],
  );

  const startRun = useCallback(
    (experimentId: string, replays?: string) =>
      call<RunView>(token, ROUTES.devRuns(experimentId), replays ? { replays } : {}),
    [token],
  );

  const attach = useCallback(
    (
      experimentId: string,
      runId: string,
      turn: { traceId: string; set?: string; scenarioId?: string; turnIndex: number },
    ) => call<{ attached: boolean }>(token, ROUTES.devRunTurns(experimentId, runId), turn),
    [token],
  );

  const detail = useCallback(
    (experimentId: string) =>
      call<{
        experiment: ExperimentView;
        runs: RunView[];
        comparisons: ComparisonView[];
        progress?: ProgressView[];
        expected?: RunExpectedView[];
        labelComparisons?: LabelComparisonView[];
      }>(token, ROUTES.devExperiment(experimentId)),
    [token],
  );

  /** The installation's scored datasets (docs/scenario-player-loop.md, step 3). */
  const scoredSets = useCallback(
    () => call<{ sets: ScoredSetView[] }>(token, ROUTES.devScoredSets),
    [token],
  );

  /**
   * Starts playing a scored dataset on the server into a run. The server
   * answers at once (HTTP 202) with how many rows there are to play; it plays
   * on in the background. Follow it with `playProgress`. A run already being
   * played into answers HTTP 409.
   */
  const playScoredSet = useCallback(
    (
      experimentId: string,
      runId: string,
      file: string,
      how: { mode: "offline" | "online"; tries: number; guards: boolean },
    ) =>
      call<PlayProgressView>(token, ROUTES.devRunSets(experimentId, runId), {
        file,
        mode: how.mode,
        tries: how.tries,
        guards: how.guards,
      }),
    [token],
  );

  /** How the play into a run is going: running, done (with its results), failed or interrupted. */
  const playProgress = useCallback(
    (experimentId: string, runId: string) =>
      call<PlayProgressView>(token, ROUTES.devRunProgress(experimentId, runId)),
    [token],
  );

  return {
    experiments,
    error,
    refresh,
    start,
    startRun,
    attach,
    detail,
    scoredSets,
    playScoredSet,
    playProgress,
  };
}
