"use client";

import { useState } from "react";
import styles from "../page.module.css";

type Props = {
  sentence: string;
  onAccept: () => void;
};

/**
 * An implicit goal is only a question (owner decision 2026-11-04): "Yes,
 * note it" opens the goal card with the purpose filled in, where the customer
 * still saves it; "No thanks" closes the question and nothing is kept.
 */
export function GoalSuggestionRow({ sentence, onAccept }: Props) {
  const [answered, setAnswered] = useState(false);
  if (answered) return null;
  return (
    <div
      className={styles.goalSuggestion}
      role="group"
      aria-label="Note this as your goal?"
      data-testid="goal-suggestion"
    >
      <p>{sentence}</p>
      <span className={styles.goalStripActions}>
        <button
          type="button"
          onClick={() => {
            setAnswered(true);
            onAccept();
          }}
        >
          Yes, note it
        </button>
        <button type="button" onClick={() => setAnswered(true)}>
          No thanks
        </button>
      </span>
    </div>
  );
}
