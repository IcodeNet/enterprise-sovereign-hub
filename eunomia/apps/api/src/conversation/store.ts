/**
 * Conversations the server owns (roadmap item 11; store choice in
 * docs/decisions/0001). Before this, the browser sent its own copy of the
 * last few messages: editable, lost on reload, and only the model ever saw
 * it. Now each turn is appended here, the server numbers turns, and the
 * history the model sees comes from here.
 *
 * A conversation belongs to the customer who started it; nobody else can
 * read or extend it. This file adapter is for development and tests; the
 * cloud demo needs Azure Table Storage (decision 0001), behind this port.
 */
import type { JsonRecordStore } from "../shared/json-record-store.js";
import type { TurnContext } from "../trace/run-context.js";
import { SerialQueue } from "../shared/serial-queue.js";

export interface ConversationTurn {
  turnNumber: number;
  at: string;
  traceId: string;
  /** What the customer asked. */
  userMessage: string;
  /** The reply sentence the customer was shown (the card is in the trace). */
  reply: string;
  intent: string;
  toolCalled: string | null;
  /**
   * The card the customer was shown with the reply (the evidence snapshot,
   * plan "Logging, sessions and environments"), so a labelled turn shows
   * everything that was on screen. Missing on turns stored before 2026-11-06.
   */
  card?: { title: string; rows: Array<{ label: string; value: string }> } | null;
  /** What the turn ran against: model, classifier, prompt and data versions, code. Missing before 2026-11-06. */
  context?: TurnContext;
}

export interface Conversation {
  conversationId: string;
  customerId: string;
  startedAt: string;
  turns: ConversationTurn[];
}

export interface ConversationStore {
  get(conversationId: string): Promise<Conversation | null>;
  /** Appends a turn, numbering it; starts the conversation for its customer when new. */
  appendTurn(
    conversationId: string,
    customerId: string,
    turn: Omit<ConversationTurn, "turnNumber">,
  ): Promise<ConversationTurn>;
  /** Every conversation of one customer, newest first (the developer view's customer record). */
  forCustomer(customerId: string): Promise<Conversation[]>;
  /** Removes every conversation of one customer (a deletion request); returns how many. */
  deleteCustomer(customerId: string): Promise<number>;
}

export class ConversationOwnershipError extends Error {
  public constructor() {
    super("conversation belongs to another customer");
    this.name = "ConversationOwnershipError";
  }
}

export class JsonConversationStore implements ConversationStore {
  private readonly serial = new SerialQueue();

  public constructor(private readonly store: JsonRecordStore<Conversation>) {}

  public async get(conversationId: string): Promise<Conversation | null> {
    const all = await this.store.list();
    return all.find((c) => c.conversationId === conversationId) ?? null;
  }

  public async appendTurn(
    conversationId: string,
    customerId: string,
    turn: Omit<ConversationTurn, "turnNumber">,
  ): Promise<ConversationTurn> {
    return this.serial.run(async () => {
      const all = await this.store.list();
      const index = all.findIndex((c) => c.conversationId === conversationId);
      const existing = index >= 0 ? all[index]! : null;
      if (existing && existing.customerId !== customerId) throw new ConversationOwnershipError();
      const numbered: ConversationTurn = {
        ...turn,
        turnNumber: (existing?.turns.length ?? 0) + 1,
      };
      const updated: Conversation = existing
        ? { ...existing, turns: [...existing.turns, numbered] }
        : { conversationId, customerId, startedAt: turn.at, turns: [numbered] };
      await this.store.save(
        existing ? all.map((c, i) => (i === index ? updated : c)) : [...all, updated],
      );
      return numbered;
    });
  }

  public async forCustomer(customerId: string): Promise<Conversation[]> {
    const all = await this.store.list();
    return all
      .filter((c) => c.customerId === customerId)
      .sort((a, b) => lastAt(b).localeCompare(lastAt(a)));
  }

  public async deleteCustomer(customerId: string): Promise<number> {
    return this.serial.run(async () => {
      const all = await this.store.list();
      const kept = all.filter((c) => c.customerId !== customerId);
      await this.store.save(kept);
      return all.length - kept.length;
    });
  }
}

/** When a conversation was last used: its newest turn, else when it started. */
const lastAt = (conversation: Conversation) =>
  conversation.turns.at(-1)?.at ?? conversation.startedAt;

/** Message budget for the model's history: the newest turns that fit, oldest dropped first. */
export const HISTORY_MAX_MESSAGES = 12;
export const HISTORY_MAX_CHARS = 6_000;

/**
 * The conversation so far as chat messages for the model, newest kept first
 * within the budget, then put back in order. Only this customer's own turns,
 * read from the server's store, never a copy the browser sent.
 */
export function historyMessages(
  conversation: Conversation | null,
): Array<{ role: "user" | "assistant"; content: string }> {
  if (!conversation) return [];
  const picked: Array<{ role: "user" | "assistant"; content: string }> = [];
  let chars = 0;
  for (const turn of [...conversation.turns].reverse()) {
    const pair = [
      { role: "user" as const, content: turn.userMessage },
      { role: "assistant" as const, content: turn.reply },
    ];
    const size = turn.userMessage.length + turn.reply.length;
    if (picked.length + 2 > HISTORY_MAX_MESSAGES || chars + size > HISTORY_MAX_CHARS) break;
    picked.unshift(...pair);
    chars += size;
  }
  return picked;
}
