import { useEffect, useRef } from "react";
import styles from "../page.module.css";
import { TurnTimeline } from "./TurnTimeline";
import { configuredLangfuseLinks } from "../model/langfuse-link";
import {
  type TurnProgressCard,
  observedSteps,
  progressStatusLabel,
  truncateProgressQuery,
} from "../model/turn-progress";

const QUERY_PREVIEW_CHARS = 60;
const langfuse = configuredLangfuseLinks;

export function TurnProgressCardView({
  card,
  selected = false,
  onSelect,
}: {
  card: TurnProgressCard;
  selected?: boolean;
  onSelect?: (messageId: string) => void;
}) {
  const ref = useRef<HTMLLIElement>(null);
  // The card of the turn picked on the rail scrolls into view inside the pane.
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [selected]);

  return (
    <li
      ref={ref}
      className={styles.progressCard}
      data-turn-card
      data-selected={selected ? "true" : "false"}
    >
      {card.messageId && onSelect ? (
        <button
          type="button"
          className={styles.progressCardSelect}
          onClick={() => card.messageId && onSelect(card.messageId)}
          // The name starts with the words on the button, so a person using voice control can say them (WCAG 2.5.3).
          aria-label={`Show in chat: ${card.queryPreview}`}
        >
          Show in chat
        </button>
      ) : null}
      <small className={styles.progressQuery}>
        {truncateProgressQuery(card.queryPreview, QUERY_PREVIEW_CHARS)}
      </small>
      <small data-testid={`progress-card-status-${card.status}`}>
        Status: {progressStatusLabel(card.status)}
      </small>
      {card.retries ? (
        <small className={styles.metaText} data-testid="progress-card-retries">
          Sent again by itself: {card.retries} {card.retries === 1 ? "time" : "times"}
        </small>
      ) : null}
      {card.traceId ? (
        <small className={styles.metaText}>
          traceId:{" "}
          {langfuse ? (
            // Developer tool: opens this turn's trace in the environment's Langfuse.
            <a
              href={langfuse.traceUrl(card.traceId)}
              target="_blank"
              rel="noreferrer"
              data-testid="open-trace"
            >
              {card.traceId}
            </a>
          ) : (
            card.traceId
          )}
          {langfuse && card.conversationId ? (
            <>
              {" · "}
              <a
                href={langfuse.sessionUrl(card.conversationId)}
                target="_blank"
                rel="noreferrer"
                data-testid="open-session"
              >
                Open session
              </a>
            </>
          ) : null}
        </small>
      ) : null}
      <ol
        className={styles.stepRail}
        data-testid="progress-step-rail"
        aria-label="Observed query steps"
      >
        {observedSteps(card).map((step) => (
          <li key={step.label} className={styles.stepItem} data-state={step.state}>
            <small>
              {step.label}: {step.detail}
            </small>
          </li>
        ))}
      </ol>
      <TurnTimeline card={card} />
    </li>
  );
}
