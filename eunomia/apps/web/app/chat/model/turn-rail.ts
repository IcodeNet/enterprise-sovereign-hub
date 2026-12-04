import { progressStatusLabel, type TurnProgressCard } from "./turn-progress";
import type { ChatMessage } from "./types";

export type RailTurn = {
  /** Id of the user message the rail jumps to. */
  messageId: string;
  question: string;
  /** Start of Eunomia's reply, shown under the question in the hover card. */
  replyPreview: string;
  /** The observability card's status for this turn ("Blocked"), when one exists. */
  status?: string;
};

const PREVIEW_LENGTH = 90;

function preview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW_LENGTH ? `${flat.slice(0, PREVIEW_LENGTH).trimEnd()}…` : flat;
}

/**
 * One rail entry per question, paired with the assistant reply that follows it.
 * The status comes from the same progress card the observability pane shows,
 * so the rail and the pane never disagree about how a turn ended.
 */
export function buildRailTurns(
  messages: ChatMessage[],
  progress: TurnProgressCard[] = [],
): RailTurn[] {
  const statusById = new Map(
    progress.flatMap((card) =>
      card.messageId ? [[card.messageId, progressStatusLabel(card.status)] as const] : [],
    ),
  );
  return messages.flatMap((message, index) => {
    if (message.role !== "user") return [];
    const reply = messages.slice(index + 1).find((next) => next.role === "assistant");
    const status = statusById.get(message.id);
    return [
      {
        messageId: message.id,
        question: message.content,
        replyPreview: reply ? preview(reply.content) : "",
        ...(status ? { status } : {}),
      },
    ];
  });
}

/** How many ticks either side of the hovered one grow, like a magnifying dock. */
export const MAGNIFY_REACH = 2;

/**
 * Steps between a tick and the hovered tick, or undefined when nothing is
 * hovered or the tick is too far away to grow. The CSS sizes ticks by this.
 */
export function tickDistance(index: number, hoveredIndex: number | null): number | undefined {
  if (hoveredIndex === null) return undefined;
  const distance = Math.abs(index - hoveredIndex);
  return distance <= MAGNIFY_REACH ? distance : undefined;
}

/**
 * Top edge for the hover card, centred on its tick but kept inside the rail's
 * height, so hovering the first or last tick never pushes the card off-screen.
 */
export function clampCardTop(anchor: number, cardHeight: number, railHeight: number): number {
  const centred = anchor - cardHeight / 2;
  const lowest = Math.max(0, railHeight - cardHeight);
  return Math.min(Math.max(centred, 0), lowest);
}

export function messageDomId(messageId: string): string {
  return `eunomia-message-${messageId}`;
}
