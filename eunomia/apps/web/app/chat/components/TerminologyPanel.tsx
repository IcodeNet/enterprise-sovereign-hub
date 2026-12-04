"use client";

import { useRef, useState } from "react";
import { useDismiss } from "../hooks/useDismiss";
import styles from "../page.module.css";

const TERMS = [
  {
    id: "term-turn",
    label: "Turn",
    meaning: "One customer prompt plus one Eunomia reply in the conversation thread.",
  },
  {
    id: "term-evidence",
    label: "Evidence",
    meaning: "Tool rows, policy/outcome steps, and trace id shown with each assistant reply.",
  },
  {
    id: "term-review-checkpoint",
    label: "Review checkpoint",
    meaning: "A turn that needs human approval before Eunomia can continue the action.",
  },
  {
    id: "term-live-events",
    label: "Live events feed",
    meaning: "Realtime customer-scoped SSE events shown in the observability side panel.",
  },
] as const;

/**
 * Shared learner vocabulary for docs and UI so terms stay consistent. It lives
 * behind a header button so the chat gets the full width; Escape closes it.
 */
export function TerminologyPanel() {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  useDismiss(
    containerRef,
    () => isOpen,
    () => setIsOpen(false),
  );

  return (
    <div
      ref={containerRef}
      className={styles.guideControl}
      onKeyDown={(event) => {
        if (event.key === "Escape") setIsOpen(false);
      }}
    >
      <button
        className={styles.guideMenuItem}
        type="button"
        aria-label="How it works"
        aria-expanded={isOpen}
        aria-controls="eunomia-guide-content"
        onClick={() => setIsOpen((open) => !open)}
      >
        <span className={styles.guideMenuIcon} aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none">
            <path
              d="M4.75 5.75h5.5a2 2 0 0 1 2 2v10.5a2 2 0 0 0-2-2h-5.5zM19.25 5.75h-5.5a2 2 0 0 0-2 2v10.5a2 2 0 0 1 2-2h5.5z"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
          </svg>
        </span>
        <span className={styles.guideMenuLabel}>How it works</span>
      </button>

      <section
        id="eunomia-guide-content"
        className={styles.terminologyPanel}
        data-testid="terminology-panel"
        aria-label="How Eunomia works"
        hidden={!isOpen}
      >
        <h2 className={styles.terminologyTitle}>What you’ll see</h2>
        <ul className={styles.terminologyList}>
          {TERMS.map((term) => (
            <li key={term.id} data-testid={term.id}>
              <strong>{term.label}</strong>
              <span>{term.meaning}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
