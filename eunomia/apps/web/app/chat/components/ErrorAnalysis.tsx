"use client";

import { useState } from "react";
import { apiUrl, authHeaders, ROUTES } from "../model/api";
import {
  errorAnalysisLine,
  VERDICT_LABEL,
  type ErrorAnalysisView,
  type FailureNoteView,
} from "../model/scenario-player";
import styles from "../page.module.css";

type Props = {
  token: string;
  /** Who is grouping: the same name as "Labelled by". */
  person: string;
};

const json = (token: string) => authHeaders(token, { "Content-Type": "application/json" });

/** One note as listed: the question, the verdict, the note and who wrote it. */
const noteLine = (note: FailureNoteView) =>
  `${note.question}: ${VERDICT_LABEL[note.verdict]}. "${note.note}" (${note.labeller})`;

/**
 * Error analysis (docs/scenario-player-loop.md, step 9): the labellers'
 * notes on the first thing that went wrong, grouped by a person into
 * failure kinds and counted. The kinds come from the notes; nothing here
 * groups a note on its own. Read on each opening, and again after each change.
 */
export function ErrorAnalysis({ token, person }: Props) {
  const [view, setView] = useState<ErrorAnalysisView | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [choice, setChoice] = useState<Record<string, string>>({});

  async function load() {
    const response = await fetch(apiUrl(ROUTES.devErrorAnalysis), {
      headers: authHeaders(token),
    }).catch(() => null);
    if (response?.ok) setView((await response.json()) as ErrorAnalysisView);
    else setMessage("The notes could not be read.");
  }

  async function makeKind() {
    if (!name.trim()) return;
    const response = await fetch(apiUrl(ROUTES.devFailureKinds), {
      method: "POST",
      headers: json(token),
      body: JSON.stringify({
        name: name.trim(),
        description: description.trim(),
        createdBy: person,
      }),
    }).catch(() => null);
    if (response?.status === 201) {
      setName("");
      setDescription("");
      setMessage(null);
      await load();
    } else {
      setMessage(
        response?.status === 409 ? "A kind with that name exists." : "The kind could not be made.",
      );
    }
  }

  async function assign(note: FailureNoteView, kind: string | null) {
    const response = await fetch(apiUrl(`${ROUTES.devFailureKinds}/assign`), {
      method: "POST",
      headers: json(token),
      body: JSON.stringify({ labelId: note.labelId, kind }),
    }).catch(() => null);
    if (!response?.ok) {
      setMessage("The note could not be moved.");
      return;
    }
    const next = (await response.json()) as Omit<ErrorAnalysisView, "installation">;
    setView((current) => (current ? { ...current, ...next } : current));
  }

  return (
    <details
      className={styles.scenarioLabel}
      data-testid="error-analysis"
      onToggle={(event) => {
        // Read afresh on every opening: labels saved since then add notes.
        if ((event.target as HTMLDetailsElement).open) void load();
      }}
    >
      <summary>Error analysis</summary>
      {view ? (
        <>
          <p className={styles.metaText} data-testid="error-analysis-line">
            {errorAnalysisLine(view)}
          </p>
          {view.kinds.map((kind) => (
            <details key={kind.id} data-testid="error-analysis-kind">
              <summary>
                {kind.name} ({kind.count})
              </summary>
              {kind.description ? <p className={styles.metaText}>{kind.description}</p> : null}
              <ul>
                {view.notes
                  .filter((note) => note.kind === kind.id)
                  .map((note) => (
                    <li key={note.labelId}>
                      {noteLine(note)}{" "}
                      <button
                        type="button"
                        className="eu-button"
                        onClick={() => void assign(note, null)}
                      >
                        Take out
                      </button>
                    </li>
                  ))}
              </ul>
            </details>
          ))}
          <ul data-testid="error-analysis-ungrouped">
            {view.notes
              .filter((note) => note.kind === null)
              .map((note) => (
                <li key={note.labelId} data-testid="error-analysis-note">
                  {noteLine(note)}{" "}
                  {view.kinds.length ? (
                    <>
                      <select
                        aria-label="Failure kind"
                        value={choice[note.labelId] ?? view.kinds[0]!.id}
                        onChange={(event) =>
                          setChoice({ ...choice, [note.labelId]: event.target.value })
                        }
                      >
                        {view.kinds.map((kind) => (
                          <option key={kind.id} value={kind.id}>
                            {kind.name}
                          </option>
                        ))}
                      </select>{" "}
                      <button
                        type="button"
                        className="eu-button"
                        onClick={() => void assign(note, choice[note.labelId] ?? view.kinds[0]!.id)}
                        data-testid="error-analysis-put"
                      >
                        Put in kind
                      </button>
                    </>
                  ) : null}
                </li>
              ))}
          </ul>
          <label className={styles.goalField}>
            <span>New failure kind</span>
            <input
              type="text"
              value={name}
              placeholder="e.g. Figure missing"
              onChange={(event) => setName(event.target.value)}
              data-testid="error-analysis-kind-name"
            />
          </label>
          <label className={styles.goalField}>
            <span>What belongs in it</span>
            <input
              type="text"
              value={description}
              placeholder="e.g. a figure was asked for and none was shown"
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="eu-button"
            disabled={!name.trim()}
            onClick={() => void makeKind()}
            data-testid="error-analysis-kind-make"
          >
            Make kind
          </button>
        </>
      ) : null}
      <span className={styles.metaText} aria-live="polite">
        {message ?? ""}
      </span>
    </details>
  );
}
