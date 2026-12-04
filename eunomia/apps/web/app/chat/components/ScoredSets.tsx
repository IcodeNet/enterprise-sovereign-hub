import { useCallback, useEffect, useState } from "react";
import type { useExperiments } from "../hooks/useExperiments";
import {
  changedRows,
  codeLabel,
  faultLine,
  guardsLine,
  playedAs,
  scoredSetLabel,
  splitCell,
  type ProgressView,
  type ScoredSetView,
} from "../model/scenario-player";
import styles from "../page.module.css";

type Props = {
  lab: Pick<ReturnType<typeof useExperiments>, "scoredSets" | "playScoredSet" | "detail">;
  experimentId: string;
  /** The run plays are added to: the current one, or a new one when none is open. */
  ensureRun: () => Promise<string | null>;
  /** True while the chat itself is playing, so the two never run at once. */
  busy: boolean;
};

/**
 * Scored datasets in the Scenario Player (docs/scenario-player-loop.md, steps
 * 3 and 4): the server plays a set into the current run, each row as its own
 * fictional resident, scored by the eval's own scorer; each run's scorecard
 * then reads against the run before it. Held-out rows are counted, never
 * shown, so a fix cannot be tuned on them. The guard sets are played beside
 * it (step 10) unless a person turns them off; a guard play is marked.
 */
export function ScoredSets({ lab, experimentId, ensureRun, busy }: Props) {
  // Each is a stable callback; the hook's object itself is new on every render.
  const { scoredSets, playScoredSet, detail } = lab;
  const [sets, setSets] = useState<ScoredSetView[]>([]);
  const [file, setFile] = useState("");
  const [progress, setProgress] = useState<ProgressView[]>([]);
  const [playing, setPlaying] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [mode, setMode] = useState<"offline" | "online">("offline");
  const [tries, setTries] = useState(1);
  /** Play the guard sets beside it (step 10): on unless a person turns it off. */
  const [guards, setGuards] = useState(true);

  const readProgress = useCallback(async () => {
    const read = await detail(experimentId).catch(() => null);
    setProgress(read?.progress ?? []);
  }, [detail, experimentId]);

  useEffect(() => {
    let cancelled = false;
    scoredSets()
      .then((listed) => {
        if (cancelled) return;
        setSets(listed.sets);
        setFile((current) => current || listed.sets[0]?.file || "");
      })
      .catch(() => {
        if (!cancelled) setNote("The scored datasets could not be read.");
      });
    void readProgress();
    return () => {
      cancelled = true;
    };
  }, [scoredSets, readProgress]);

  async function score() {
    setPlaying(true);
    setNote(null);
    try {
      const runId = await ensureRun();
      if (!runId) {
        setNote("A run could not be started.");
        return;
      }
      const played = await playScoredSet(experimentId, runId, file, { mode, tries, guards });
      const refused =
        played.signInRefused.length > 0
          ? `Not scored: the server could not sign in as ${played.signInRefused.join(", ")}. `
          : "";
      const guarded = guardsLine(played.guards ?? []);
      if (refused || guarded) setNote(`${refused}${guarded}`.trim());
      await readProgress();
    } catch {
      setNote("The set could not be scored.");
    } finally {
      setPlaying(false);
    }
  }

  if (sets.length === 0) {
    return note ? <p className={styles.metaText}>{note}</p> : null;
  }
  const shown = progress.filter((p) => p.file === file);
  return (
    <div data-testid="scored-sets">
      <label className={styles.goalField}>
        <span>Scored dataset</span>
        <select
          value={file}
          onChange={(event) => setFile(event.target.value)}
          data-testid="scored-set"
        >
          {sets.map((set) => (
            <option key={set.file} value={set.file}>
              {scoredSetLabel(set)}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.goalField}>
        <span>Answers from</span>
        <select
          value={mode}
          onChange={(event) => {
            const next = event.target.value === "online" ? "online" : "offline";
            setMode(next);
            // A live model's answers vary: one try per row says little (step 6).
            setTries(next === "online" ? 3 : 1);
          }}
          data-testid="scored-set-mode"
        >
          <option value="offline">The rules (offline)</option>
          <option value="online">A live model</option>
        </select>
      </label>
      <label className={styles.goalField}>
        <span>Tries per row</span>
        <input
          type="number"
          min={1}
          max={5}
          value={tries}
          onChange={(event) => setTries(Math.min(5, Math.max(1, Number(event.target.value) || 1)))}
          data-testid="scored-set-tries"
        />
      </label>
      <label className={styles.goalField}>
        <span>Guard sets beside it</span>
        <input
          type="checkbox"
          checked={guards}
          onChange={(event) => setGuards(event.target.checked)}
          data-testid="scored-set-guards"
        />
      </label>
      <button
        type="button"
        className="eu-button"
        disabled={playing || busy || file === ""}
        onClick={() => void score()}
        data-testid="scored-set-play"
      >
        {playing ? "Scoring…" : "Score into this run"}
      </button>
      <p className={styles.metaText}>Held-out rows are counted, never shown.</p>
      {note ? (
        <p className={styles.metaText} aria-live="polite">
          {note}
        </p>
      ) : null}
      {shown.length > 0 ? (
        <table className={styles.toolResultTable} data-testid="scored-progress">
          <thead>
            <tr>
              <th scope="col">Run</th>
              <th scope="col">Code</th>
              <th scope="col">Dev</th>
              <th scope="col">Held-out</th>
              <th scope="col">Regression</th>
              <th scope="col">Against the run before</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((p, index) => (
              <tr key={`${p.runId}-${p.guard ?? "full"}`}>
                <th scope="row">
                  {index + 1}
                  {p.guard ? " (guard)" : ""}
                </th>
                <td>
                  {codeLabel(p.code)}
                  <br />
                  {playedAs(p)}
                </td>
                <td>{splitCell(p.splits.dev)}</td>
                <td>{splitCell(p.splits["held-out"])}</td>
                <td>{splitCell(p.splits.regression)}</td>
                <td>
                  {faultLine(p) ? (
                    <>
                      <strong>{faultLine(p)}</strong>
                      <br />
                    </>
                  ) : null}
                  {p.comparison ? p.comparison.line : "First run"}
                  {p.comparison && changedRows(p.comparison) ? (
                    <>
                      <br />
                      {changedRows(p.comparison)}
                    </>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
