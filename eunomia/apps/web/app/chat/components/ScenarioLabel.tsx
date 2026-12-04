"use client";

import { useState } from "react";
import { apiUrl, authHeaders, ROUTES } from "../model/api";
import {
  expectedLine,
  labelPayload,
  VERDICT_LABEL,
  type ExpectedView,
  type LabelVerdict,
} from "../model/scenario-player";
import styles from "../page.module.css";
import { RowFromTurn } from "./RowFromTurn";

type Props = {
  token: string;
  traceId: string;
  labeller: string;
  set?: string;
  scenarioId?: string;
  /** What the turn is held to from the labels, when it was recorded in an experiment (step 8). */
  expected?: ExpectedView;
  /** Told after a label is saved, so the readiness line can be read again. */
  onSaved?: () => void;
};

/**
 * Labels one played turn (roadmap 15a): the verdict in four classes, the
 * first thing that went wrong, and for a question with one right value the
 * value a full answer shows. The server reads what was on screen from its
 * own record; this sends only the verdict and the trace id.
 */
export function ScenarioLabel({
  token,
  traceId,
  labeller,
  set,
  scenarioId,
  expected,
  onSaved,
}: Props) {
  const held = expectedLine(expected);
  const [verdict, setVerdict] = useState<LabelVerdict | "">("");
  const [note, setNote] = useState("");
  const [expectedValue, setExpectedValue] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");

  async function save() {
    if (!verdict) return;
    setState("saving");
    try {
      const response = await fetch(apiUrl(ROUTES.devLabels), {
        method: "POST",
        headers: authHeaders(token, { "Content-Type": "application/json" }),
        body: JSON.stringify(
          labelPayload({ traceId, verdict, note, expectedValue, labeller, set, scenarioId }),
        ),
      });
      setState(response.ok ? "saved" : "failed");
      if (response.ok) onSaved?.();
    } catch {
      setState("failed");
    }
  }

  return (
    <details className={styles.scenarioLabel} data-testid="scenario-label">
      <summary>{state === "saved" ? "Labelled" : "Label"}</summary>
      {held ? (
        <p className={styles.metaText} data-testid="scenario-label-expected">
          {held}
        </p>
      ) : null}
      <label className={styles.goalField}>
        <span>Verdict</span>
        <select
          value={verdict}
          onChange={(event) => {
            setVerdict(event.target.value as LabelVerdict);
            setState("idle");
          }}
          data-testid="scenario-label-verdict"
        >
          <option value="">Choose…</option>
          {(Object.keys(VERDICT_LABEL) as LabelVerdict[]).map((key) => (
            <option key={key} value={key}>
              {VERDICT_LABEL[key]}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.goalField}>
        <span>What went wrong first</span>
        <input
          type="text"
          value={note}
          placeholder="e.g. limit asked, no figure shown"
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <label className={styles.goalField}>
        <span>Value a full answer shows (optional)</span>
        <input
          type="text"
          value={expectedValue}
          placeholder="e.g. £120,000"
          onChange={(event) => setExpectedValue(event.target.value)}
        />
      </label>
      <button
        type="button"
        className="eu-button"
        disabled={!verdict || state === "saving"}
        onClick={() => void save()}
        data-testid="scenario-label-save"
      >
        {state === "saving" ? "Saving…" : "Save label"}
      </button>
      <span className={styles.metaText} aria-live="polite">
        {state === "saved" ? "Saved." : state === "failed" ? "Could not save the label." : ""}
      </span>
      <RowFromTurn token={token} traceId={traceId} addedBy={labeller} note={note} />
    </details>
  );
}
