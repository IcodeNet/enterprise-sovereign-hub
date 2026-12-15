"use client";

import { useEffect, useRef, useState } from "react";
import type { SentTurn } from "../hooks/useChatTurns";
import { useExperiments } from "../hooks/useExperiments";
import { authHeaders, ROUTES } from "../model/api";
import { useQuestionLibrary } from "../hooks/useQuestionLibrary";
import {
  asCustomer,
  comparisonSummary,
  expectedSummary,
  KIND_LABEL,
  matching,
  NO_QUESTION_SETS,
  playedSummary,
  readinessLine,
  scenariosFromRun,
  setLabel,
  setsFor,
  turnKind,
  writtenFor,
  type ExpectedView,
  type ReadinessView,
  type Scenario,
  type TeamFilter,
  type TurnKind,
} from "../model/scenario-player";
import styles from "../page.module.css";
import { ScenarioLabel } from "./ScenarioLabel";
import { ErrorAnalysis } from "./ErrorAnalysis";
import { ScoredSets } from "./ScoredSets";

type Props = {
  token: string;
  /** The experiment, when one is recording, tags the turn's trace (roadmap 15a). */
  send: (message: string, experimentId?: string) => Promise<SentTurn | null>;
  startNewConversation: () => void;
  /** Told when the sidebar opens or closes, so the page can make room for it. */
  onOpenChange?: (open: boolean) => void;
  /** Where the FAQ step searches, for every turn (owner ask 2026-11-06). */
  faqSource?: "builtin" | "corpus";
  onFaqSourceChange?: (source: "builtin" | "corpus") => void;
  /** The installation's test customers, so a question written for one of them says so (step 13). */
  people?: Array<{ token: string; name: string; firstName: string }>;
  /** Signs in as another test customer, from a question written for them. */
  onSignInAs?: (token: string) => void;
};

/** A short pause between turns. The next turn does not rely on it: see waitForRenderAfter. */
const BETWEEN_TURNS_MS = 60;
/** How often to look whether the page has drawn again after a turn. */
const RENDER_POLL_MS = 20;
/**
 * The most to wait for that, so a page that never draws again cannot stop a
 * series for good. A turn always changes the page (its question, its reply,
 * the busy state), so in practice the wait ends long before this.
 */
const RENDER_WAIT_LIMIT_MS = 10_000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The Scenario Player (owner ask 2026-11-04), developer view only: a left
 * sidebar to play one question, a series, or a whole set (green or red team)
 * through the real chat, and see what each turn came back as. Each scenario
 * starts a new conversation unless the developer turns that off, so a series
 * is measured on its own; its turns share one conversation, so follow-ups
 * and changes of focus are tested as a customer would meet them.
 */
export function ScenarioPlayer({
  token,
  send,
  startNewConversation,
  onOpenChange,
  faqSource = "builtin",
  onFaqSourceChange,
  people = [],
  onSignInAs,
}: Props) {
  const [open, setOpenState] = useState(false);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };
  const library = useQuestionLibrary(token, open);
  const [team, setTeam] = useState<TeamFilter>("all");
  const [source, setSource] = useState<string>("");
  const [query, setQuery] = useState("");
  const [freshConversation, setFreshConversation] = useState(true);
  const [results, setResults] = useState<Record<string, TurnKind[]>>({});
  /** Each played turn's trace id, by the same key as the results, so it can be labelled. */
  const [traceIds, setTraceIds] = useState<Record<string, Array<string | undefined>>>({});
  const [labeller, setLabeller] = useState("developer");
  const [playing, setPlaying] = useState<string | null>(null);
  /** Roadmap 15a: the experiment plays are recorded to, and its current run. */
  const lab = useExperiments(token, open);
  const [experimentId, setExperimentId] = useState("");
  const [runId, setRunId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newTesting, setNewTesting] = useState("");
  const [experimentNote, setExperimentNote] = useState<string | null>(null);
  /** Each recorded turn's expected value from the labels, by trace id (step 8). */
  const [expectedByTrace, setExpectedByTrace] = useState<Record<string, ExpectedView>>({});
  /** How far the installation is through labelling; read on opening and after each saved label. */
  const [readiness, setReadiness] = useState<string | null>(null);
  const [readinessKey, setReadinessKey] = useState(0);
  useEffect(() => {
    if (!open || !token) return;
    let cancelled = false;
    fetch(ROUTES.devReadiness, { headers: authHeaders(token) })
      .then(async (response) => (response.ok ? ((await response.json()) as ReadinessView) : null))
      .then((view) => {
        if (!cancelled) setReadiness(view ? readinessLine(view) : null);
      })
      .catch(() => {
        if (!cancelled) setReadiness(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, token, readinessKey]);
  const stopRequested = useRef(false);
  /** The latest send: it is rebuilt each render, and a series must use the one that saw the last reply. */
  const sendRef = useRef(send);
  /** How many times the page has been drawn: each drawing gives sendRef a fresh send. */
  const renders = useRef(0);
  useEffect(() => {
    sendRef.current = send;
    renders.current += 1;
  });

  /**
   * Waits until the page has been drawn again since `seen` (a count from
   * `renders`), so sendRef holds a send built from the latest state.
   *
   * Issue #166: the series used to wait a fixed 60 ms after each reply and
   * then send the next question. On a busy machine the page had not been
   * drawn again by then, so sendRef still held the send from while the last
   * turn was running. That send saw the chat as busy and refused the
   * question: the question was marked "failed", although it was never sent,
   * and it got no card in the Observability pane. Had it been sent, it would
   * have carried the conversation as it was before the last reply.
   */
  async function waitForRenderAfter(seen: number): Promise<void> {
    const giveUpAt = Date.now() + RENDER_WAIT_LIMIT_MS;
    while (renders.current === seen && Date.now() < giveUpAt) {
      await wait(RENDER_POLL_MS);
    }
  }

  const visibleSets = setsFor(library.sets, team);
  const set = visibleSets.find((candidate) => candidate.source === source) ?? visibleSets[0];
  const scenarios = set ? matching(set.scenarios, query) : [];
  const resultKey = (scenario: Scenario) => `${set?.source ?? ""}#${scenario.id}`;
  const playedKinds = Object.values(results).flat();

  async function playScenario(scenario: Scenario & { set?: string }, run: string | null) {
    const setName = scenario.set ?? set?.source;
    if (freshConversation) {
      const seen = renders.current;
      startNewConversation();
      await waitForRenderAfter(seen);
      await wait(BETWEEN_TURNS_MS);
    }
    const kinds: TurnKind[] = [];
    const traces: Array<string | undefined> = [];
    for (const said of scenario.turns) {
      if (stopRequested.current) break;
      const sent = await sendRef.current(
        asCustomer(said, library.placeholders),
        run && experimentId ? experimentId : undefined,
      );
      // Counted at once, before the page can draw the reply.
      const seen = renders.current;
      kinds.push(turnKind(sent));
      traces.push(sent?.traceId);
      if (run && experimentId && sent?.traceId) {
        await lab
          .attach(experimentId, run, {
            traceId: sent.traceId,
            ...(setName ? { set: setName } : {}),
            scenarioId: scenario.id,
            turnIndex: traces.length - 1,
          })
          .catch(() => setExperimentNote("A turn could not be added to the run."));
      }
      setResults((current) => ({ ...current, [resultKey(scenario)]: [...kinds] }));
      setTraceIds((current) => ({ ...current, [resultKey(scenario)]: [...traces] }));
      // A question that was not sent (null) changed nothing, so there is nothing to wait for.
      if (sent) await waitForRenderAfter(seen);
      await wait(BETWEEN_TURNS_MS);
    }
  }

  /** The run plays are added to: the current one, or a new one when none is open. */
  async function currentRun(replays?: string): Promise<string | null> {
    if (!experimentId) return null;
    if (runId && !replays) return runId;
    const run = await lab.startRun(experimentId, replays);
    setRunId(run.runId);
    return run.runId;
  }

  async function play(label: string, list: Array<Scenario & { set?: string }>, replays?: string) {
    stopRequested.current = false;
    setPlaying(label);
    try {
      const run = await currentRun(replays).catch(() => {
        setExperimentNote("A run could not be started; playing without recording.");
        return null;
      });
      for (const scenario of list) {
        if (stopRequested.current) break;
        await playScenario(scenario, run);
      }
      if (run && experimentId) await showComparison();
    } finally {
      setPlaying(null);
    }
  }

  async function showComparison() {
    const read = await lab.detail(experimentId).catch(() => null);
    if (!read) {
      // Say so rather than leave "Recording to …" showing as if nothing happened.
      setExperimentNote("The run was recorded, but the experiment could not be read back.");
      return;
    }
    const latest = read.expected?.at(-1);
    const labels = expectedSummary(latest, read.labelComparisons?.at(-1));
    setExpectedByTrace(
      Object.fromEntries(
        (read.expected ?? []).flatMap((run) => run.turns.map((t) => [t.traceId, t.expected])),
      ),
    );
    setExperimentNote(
      `${read.runs.length} run${read.runs.length === 1 ? "" : "s"}. ${comparisonSummary(read.comparisons.at(-1))}${labels ? ` ${labels}` : ""}`,
    );
  }

  /** "Run again": the last run's questions, as a new run that is compared with it. */
  async function runAgain() {
    const read = await lab.detail(experimentId).catch(() => null);
    const last = read?.runs.at(-1);
    if (!last || last.turns.length === 0) {
      setExperimentNote("Nothing recorded yet to run again.");
      return;
    }
    await play("again", scenariosFromRun(last), last.runId);
  }

  async function startExperiment() {
    try {
      const experiment = await lab.start(newName, newTesting);
      setExperimentId(experiment.id);
      setRunId(null);
      setNewName("");
      setNewTesting("");
      setExperimentNote(`Recording to: ${experiment.name}`);
    } catch {
      setExperimentNote("The experiment could not be started (is the name already used today?).");
    }
  }

  return (
    <div>
      {/* A tab on the left edge, where the sidebar opens: it takes no room in the header. */}
      <button
        type="button"
        className={styles.scenarioTab}
        hidden={open}
        aria-expanded={open}
        aria-controls="eunomia-scenario-player"
        data-testid="scenario-player-button"
        onClick={() => setOpen(!open)}
      >
        Scenario Player
      </button>

      <aside
        id="eunomia-scenario-player"
        className={styles.scenarioPlayer}
        data-testid="scenario-player"
        aria-label="Scenario Player"
        hidden={!open}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
      >
        <header className={styles.scenarioHeader}>
          <h2>Scenario Player</h2>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Close the Scenario Player"
          >
            Close
          </button>
        </header>

        {library.loading ? <p className={styles.metaText}>Loading questions…</p> : null}
        {library.error ? (
          <p className={styles.errorText} role="alert">
            {library.error}
          </p>
        ) : null}
        {!library.loading && !library.error && library.sets.length === 0 ? (
          <p className={styles.metaText} data-testid="scenario-empty">
            {NO_QUESTION_SETS}
          </p>
        ) : null}

        <div className={styles.scenarioControls} data-testid="scenario-experiment">
          <label className={styles.goalField}>
            <span>Experiment</span>
            <select
              value={experimentId}
              onChange={(event) => {
                setExperimentId(event.target.value);
                setRunId(null);
                setExperimentNote(null);
              }}
              data-testid="scenario-experiment-select"
            >
              <option value="">None: plays are not recorded</option>
              {lab.experiments.map((experiment) => (
                <option key={experiment.id} value={experiment.id}>
                  {experiment.name} ({experiment.createdAt.slice(0, 10)})
                </option>
              ))}
            </select>
          </label>
          {experimentId ? (
            <div className={styles.scenarioActions}>
              <button
                type="button"
                className="eu-button"
                disabled={playing !== null}
                onClick={() => {
                  setRunId(null);
                  setExperimentNote("The next play starts a new run.");
                }}
              >
                New run
              </button>
              <button
                type="button"
                className="eu-button"
                disabled={playing !== null}
                onClick={() => void runAgain()}
                data-testid="scenario-run-again"
              >
                Run again
              </button>
              <ScoredSets
                lab={lab}
                experimentId={experimentId}
                ensureRun={() => currentRun()}
                busy={playing !== null}
              />
            </div>
          ) : (
            <details>
              <summary>Start an experiment</summary>
              <label className={styles.goalField}>
                <span>Name</span>
                <input
                  type="text"
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  data-testid="scenario-experiment-name"
                />
              </label>
              <label className={styles.goalField}>
                <span>What is being tested</span>
                <input
                  type="text"
                  value={newTesting}
                  onChange={(event) => setNewTesting(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="eu-button"
                disabled={newName.trim() === ""}
                onClick={() => void startExperiment()}
                data-testid="scenario-experiment-start"
              >
                Start experiment
              </button>
            </details>
          )}
          {experimentNote || lab.error ? (
            <p
              className={styles.metaText}
              aria-live="polite"
              data-testid="scenario-experiment-note"
            >
              {experimentNote ?? lab.error}
            </p>
          ) : null}
        </div>

        <div className={styles.scenarioControls}>
          <div role="radiogroup" aria-label="Team" className={styles.scenarioTeams}>
            {(["all", "green", "red"] as const).map((option) => (
              <label key={option}>
                <input
                  type="radio"
                  name="scenario-team"
                  checked={team === option}
                  onChange={() => setTeam(option)}
                />
                {option === "all" ? "All" : option === "green" ? "Green team" : "Red team"}
              </label>
            ))}
          </div>
          <label className={styles.goalField}>
            <span>Question set</span>
            <select
              value={set?.source ?? ""}
              onChange={(event) => setSource(event.target.value)}
              data-testid="scenario-set"
            >
              {visibleSets.map((candidate) => (
                <option key={`${candidate.origin}:${candidate.source}`} value={candidate.source}>
                  {setLabel(candidate)}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.goalField}>
            <span>Search</span>
            <input
              type="search"
              value={query}
              placeholder="e.g. notice ISA"
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <label className={styles.consentOption}>
            <input
              type="checkbox"
              checked={freshConversation}
              onChange={(event) => setFreshConversation(event.target.checked)}
            />
            <span>Start each scenario in a new conversation</span>
          </label>
          <div className={styles.scenarioActions}>
            {playing ? (
              <button
                type="button"
                className="eu-button"
                onClick={() => {
                  stopRequested.current = true;
                }}
              >
                Stop
              </button>
            ) : (
              <button
                type="button"
                className="eu-button"
                data-variant="primary"
                disabled={scenarios.length === 0}
                onClick={() => void play("all", scenarios)}
                data-testid="scenario-play-all"
              >
                Play all {scenarios.length}
              </button>
            )}
            <button
              type="button"
              className="eu-button"
              onClick={() => {
                setResults({});
                setTraceIds({});
              }}
            >
              Clear results
            </button>
          </div>
          {onFaqSourceChange ? (
            <label className={styles.goalField}>
              <span>FAQ answered from</span>
              <select
                value={faqSource}
                onChange={(event) => onFaqSourceChange(event.target.value as "builtin" | "corpus")}
                data-testid="scenario-faq-source"
              >
                <option value="builtin">Built-in passages</option>
                <option value="corpus">The installation&apos;s corpus</option>
              </select>
            </label>
          ) : null}
          <label className={styles.goalField}>
            <span>Labelled by</span>
            <input
              type="text"
              value={labeller}
              onChange={(event) => setLabeller(event.target.value)}
              data-testid="scenario-labeller"
            />
          </label>
          <ErrorAnalysis token={token} person={labeller} />
          {readiness ? (
            <p className={styles.metaText} data-testid="scenario-readiness">
              {readiness}
            </p>
          ) : null}
          <p className={styles.metaText} data-testid="scenario-summary" aria-live="polite">
            {playedSummary(playedKinds)}
          </p>
        </div>

        <ol className={styles.scenarioList}>
          {scenarios.map((scenario) => {
            const kinds = results[resultKey(scenario)] ?? [];
            const traces = traceIds[resultKey(scenario)] ?? [];
            return (
              <li key={scenario.id} data-testid="scenario-item">
                {(() => {
                  const other = writtenFor(scenario, token, people);
                  return other ? (
                    <p className={styles.metaText} data-testid="scenario-written-for">
                      {other.line}{" "}
                      {onSignInAs ? (
                        <button
                          type="button"
                          className="eu-button"
                          onClick={() => onSignInAs(other.token)}
                        >
                          Sign in as them
                        </button>
                      ) : null}
                    </p>
                  ) : null;
                })()}
                <div className={styles.scenarioTurns}>
                  {scenario.turns.map((said, index) => (
                    <span key={`${scenario.id}-${index}`}>
                      {scenario.turns.length > 1 ? <small>{index + 1}. </small> : null}
                      {asCustomer(said, library.placeholders)}
                      {kinds[index] ? (
                        <span className={styles.scenarioKind} data-kind={kinds[index]}>
                          {KIND_LABEL[kinds[index]]}
                        </span>
                      ) : null}
                      {traces[index] ? (
                        <ScenarioLabel
                          key={traces[index]}
                          token={token}
                          traceId={traces[index]}
                          labeller={labeller}
                          set={set?.source}
                          scenarioId={scenario.id}
                          {...(expectedByTrace[traces[index]]
                            ? { expected: expectedByTrace[traces[index]] }
                            : {})}
                          onSaved={() => {
                            setReadinessKey((key) => key + 1);
                            if (experimentId) void showComparison();
                          }}
                        />
                      ) : null}
                    </span>
                  ))}
                </div>
                <button
                  type="button"
                  className="eu-button"
                  disabled={playing !== null}
                  onClick={() => void play(scenario.id, [scenario])}
                >
                  {scenario.turns.length > 1 ? `Play ${scenario.turns.length} turns` : "Play"}
                </button>
              </li>
            );
          })}
        </ol>
      </aside>
    </div>
  );
}
