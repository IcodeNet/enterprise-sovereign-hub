"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "../page.module.css";
import { clampCardTop, messageDomId, tickDistance, type RailTurn } from "../model/turn-rail";

type Props = {
  turns: RailTurn[];
  /** The turn selected anywhere on the page (rail or observability); drives the active tick. */
  selectedId?: string | null;
  onSelect?: (messageId: string) => void;
};

/** `anchor` is the hovered tick's centre, measured from the top of the rail. */
type Preview = { messageId: string; anchor: number };

/**
 * A short wait before a pointer hover opens the card, so sweeping the pointer
 * down the rail does not flash a card for every tick it crosses. Keyboard focus
 * opens it straight away.
 */
const HOVER_DELAY_MS = 80;

/**
 * A tick per question. Hover or focus shows the question; click scrolls the thread to it.
 *
 * The preview card is rendered once, outside the tick list, and placed next to
 * the hovered tick. The list scrolls when there are many turns, and a scrolling
 * box clips anything positioned outside it, so a card inside the list was cut
 * off and never visible.
 */
export function TurnRail({ turns, selectedId, onSelect }: Props) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [cardTop, setCardTop] = useState(0);
  const railRef = useRef<HTMLElement>(null);
  const cardRef = useRef<HTMLSpanElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * The card's height depends on its text, so it is measured after render and
   * placed before the browser paints; a layout effect runs in that gap.
   */
  useLayoutEffect(() => {
    const rail = railRef.current;
    const card = cardRef.current;
    if (!preview || !rail || !card) return;
    setCardTop(clampCardTop(preview.anchor, card.offsetHeight, rail.offsetHeight));
  }, [preview]);

  useEffect(
    () => () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
    },
    [],
  );

  if (turns.length === 0) return null;

  const chosen = selectedId ?? pickedId;
  const activeId =
    chosen !== null && turns.some((turn) => turn.messageId === chosen)
      ? chosen
      : turns[turns.length - 1]?.messageId;

  const previewTurn = preview ? turns.find((turn) => turn.messageId === preview.messageId) : null;
  const previewNumber = previewTurn ? turns.indexOf(previewTurn) + 1 : 0;

  const cancelPending = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  };

  const showPreview = (messageId: string, tick: HTMLElement) => {
    cancelPending();
    const rail = railRef.current;
    if (!rail) return;
    const railBox = rail.getBoundingClientRect();
    const tickBox = tick.getBoundingClientRect();
    setPreview({ messageId, anchor: tickBox.top - railBox.top + tickBox.height / 2 });
  };

  const hidePreview = () => {
    cancelPending();
    setPreview(null);
  };

  const jumpTo = (messageId: string) => {
    setPickedId(messageId);
    onSelect?.(messageId);
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document
      .getElementById(messageDomId(messageId))
      ?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  };

  return (
    <nav
      ref={railRef}
      className={styles.turnRail}
      aria-label="Conversation turns"
      data-testid="turn-rail"
      onMouseLeave={() => setHoveredIndex(null)}
    >
      <ol className={styles.turnRailList}>
        {turns.map((turn, index) => (
          <li key={turn.messageId} className={styles.turnRailItem}>
            <button
              type="button"
              className={styles.turnTick}
              data-active={turn.messageId === activeId}
              data-distance={tickDistance(index, hoveredIndex)}
              aria-label={`Go to question ${index + 1}: ${turn.question}`}
              aria-current={turn.messageId === activeId ? "true" : undefined}
              onClick={() => jumpTo(turn.messageId)}
              onMouseEnter={(event) => {
                setHoveredIndex(index);
                const tick = event.currentTarget;
                cancelPending();
                hoverTimer.current = setTimeout(
                  () => showPreview(turn.messageId, tick),
                  HOVER_DELAY_MS,
                );
              }}
              onFocus={(event) => {
                setHoveredIndex(index);
                showPreview(turn.messageId, event.currentTarget);
              }}
              onMouseLeave={hidePreview}
              onBlur={() => {
                setHoveredIndex(null);
                hidePreview();
              }}
            />
          </li>
        ))}
      </ol>
      {preview && previewTurn ? (
        <span ref={cardRef} className={styles.turnCard} role="tooltip" style={{ top: cardTop }}>
          <span className={styles.turnCardMeta}>
            Question {previewNumber}
            {previewTurn.status ? ` · ${previewTurn.status}` : null}
          </span>
          <strong className={styles.turnCardQuestion}>{previewTurn.question}</strong>
          {previewTurn.replyPreview ? (
            <span className={styles.turnCardReply}>{previewTurn.replyPreview}</span>
          ) : null}
        </span>
      ) : null}
    </nav>
  );
}
