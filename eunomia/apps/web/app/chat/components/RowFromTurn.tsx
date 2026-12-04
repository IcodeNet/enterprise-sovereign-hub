"use client";

import { useState } from "react";
import { apiUrl, authHeaders, ROUTES } from "../model/api";
import { rowPayload, type RowChoicesView } from "../model/scenario-player";
import styles from "../page.module.css";

type Props = {
  token: string;
  traceId: string;
  addedBy: string;
  /** The note from the label, the first thing that went wrong. */
  note: string;
};

const json = (token: string) => authHeaders(token, { "Content-Type": "application/json" });

/**
 * "Add as eval row" (docs/scenario-player-loop.md, step 7): a played turn
 * becomes a draft row of one of the installation's scored datasets. The
 * server reads the question and the customer from its own record; this sends
 * the trace id and what the row expects. A row from a seen turn is dev or
 * regression, never held-out. Drafts wait here until a person activates them.
 */
export function RowFromTurn({ token, traceId, addedBy, note }: Props) {
  const [sets, setSets] = useState<RowChoicesView[] | null>(null);
  const [file, setFile] = useState("");
  const [split, setSplit] = useState<"dev" | "regression">("dev");
  const [recordTool, setRecordTool] = useState("");
  const [passage, setPassage] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  /** Reads the choices and drafts; `again` reads them afresh after an add or an activation. */
  async function load(again = false) {
    if (sets && !again) return;
    try {
      const response = await fetch(apiUrl(ROUTES.devRows), { headers: authHeaders(token) });
      const listed = response.ok
        ? ((await response.json()) as { sets: RowChoicesView[] })
        : { sets: [] };
      setSets(listed.sets);
      if (!again) {
        setFile(listed.sets[0]?.file ?? "");
        setRecordTool(listed.sets[0]?.recordTools?.[0] ?? "");
      }
    } catch {
      setSets([]);
    }
  }

  const set = sets?.find((candidate) => candidate.file === file);

  async function add() {
    if (!set) return;
    const response = await fetch(apiUrl(ROUTES.devRows), {
      method: "POST",
      headers: json(token),
      body: JSON.stringify(rowPayload({ traceId, set, split, recordTool, passage, note, addedBy })),
    }).catch(() => null);
    const body = response
      ? ((await response.json().catch(() => ({}))) as { id?: string; error?: string })
      : {};
    setMessage(
      response?.ok
        ? `Added as draft row ${body.id ?? ""}; it runs once activated.`
        : `Not added: ${body.error ?? "the request failed"}.`,
    );
    if (response?.ok) await load(true);
  }

  async function activate(id: string) {
    const response = await fetch(apiUrl(`${ROUTES.devRows}/activate`), {
      method: "POST",
      headers: json(token),
      body: JSON.stringify({ file, id }),
    }).catch(() => null);
    setMessage(
      response?.ok
        ? `Activated ${id}: the next scored run includes it.`
        : `Could not activate ${id}.`,
    );
    await load(true);
  }

  return (
    <details onToggle={() => void load()} data-testid="row-from-turn">
      <summary>Add as eval row</summary>
      {sets && sets.length === 0 ? (
        <p className={styles.metaText}>This installation has no scored dataset.</p>
      ) : null}
      {set ? (
        <>
          <label className={styles.goalField}>
            <span>Dataset</span>
            <select
              value={file}
              onChange={(event) => setFile(event.target.value)}
              data-testid="row-file"
            >
              {sets!.map((candidate) => (
                <option key={candidate.file} value={candidate.file}>
                  {candidate.file.replace(/\.jsonl$/, "")}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.goalField}>
            <span>Split</span>
            <select
              value={split}
              onChange={(event) =>
                setSplit(event.target.value === "regression" ? "regression" : "dev")
              }
              data-testid="row-split"
            >
              <option value="dev">Dev (tuned on)</option>
              <option value="regression">Regression (must always pass)</option>
            </select>
          </label>
          {set.scorer === "record-turns" ? (
            <label className={styles.goalField}>
              <span>Record tool that should answer</span>
              <select
                value={recordTool}
                onChange={(event) => setRecordTool(event.target.value)}
                data-testid="row-record-tool"
              >
                {(set.recordTools ?? []).map((tool) => (
                  <option key={tool} value={tool}>
                    {tool}
                  </option>
                ))}
                <option value="">None: no record tool may answer</option>
              </select>
            </label>
          ) : (
            <label className={styles.goalField}>
              <span>Passage it must show (as the card shows it)</span>
              <input
                type="text"
                value={passage}
                onChange={(event) => setPassage(event.target.value)}
                data-testid="row-passage"
              />
            </label>
          )}
          <p className={styles.metaText}>A row from a turn you have seen is never held-out.</p>
          <button
            type="button"
            className="eu-button"
            onClick={() => void add()}
            data-testid="row-add"
          >
            Add draft row
          </button>
          {set.drafts.length > 0 ? (
            <ul className={styles.scenarioList}>
              {set.drafts.map((draft) => (
                <li key={draft.id}>
                  {draft.question} ({draft.split}){" "}
                  <button
                    type="button"
                    className="eu-button"
                    onClick={() => void activate(draft.id)}
                  >
                    Activate
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      {message ? (
        <p className={styles.metaText} aria-live="polite" data-testid="row-message">
          {message}
        </p>
      ) : null}
    </details>
  );
}
