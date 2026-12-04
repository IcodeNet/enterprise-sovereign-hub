/**
 * The public API's conversations and message receipts (docs/public-api.md).
 * A platform names its conversations and messages with its own ids; the turns
 * themselves stay in the ConversationStore, under an id of ours.
 *
 * A receipt is what makes a retry safe: the first attempt writes "in
 * progress", a repeat gets the stored reply, and the store's unique row
 * decides the winner when two arrive at once. Its own table, not new columns
 * on `conversations`, so web chat's store is untouched.
 */
export type ConversationStatus = "open" | "with_person" | "finished";
export type AssigneeType = "agent" | "person";

export interface PublicConversation {
  id: string;
  conversationId: string;
  customerId: string;
  channel: string;
  status: ConversationStatus;
  assigneeType: AssigneeType;
  assigneeId: string | null;
  metadata: unknown;
  createdAt: string;
  updatedAt: string;
}

export type ReceiptStart =
  | { kind: "started" }
  | { kind: "done"; response: unknown }
  | { kind: "in_progress" }
  | { kind: "conflict" };

export interface ReceiptInput {
  conversationId: string;
  messageId: string;
  customerId: string;
  bodyHash: string;
  at: string;
  /** An "in progress" receipt older than this was left by a crash and may be taken over. */
  staleBefore: string;
}

export interface PublicConversationStore {
  /** Creates it, or returns the one already under that id with `created: false`. */
  create(conversation: PublicConversation): Promise<{
    conversation: PublicConversation;
    created: boolean;
  }>;
  get(id: string): Promise<PublicConversation | null>;
  update(
    id: string,
    change: Pick<PublicConversation, "status" | "assigneeType" | "assigneeId" | "updatedAt">,
  ): Promise<PublicConversation | null>;
  beginReceipt(input: ReceiptInput): Promise<ReceiptStart>;
  completeReceipt(conversationId: string, messageId: string, response: unknown): Promise<void>;
  /** The attempt failed: a retry must be able to run it again. */
  abandonReceipt(conversationId: string, messageId: string): Promise<void>;
}

interface Receipt extends ReceiptInput {
  status: "in_progress" | "done";
  response?: unknown;
}

/** Tests, and nowhere else: conversations and receipts must survive a restart. */
export class MemoryPublicConversationStore implements PublicConversationStore {
  private readonly conversations = new Map<string, PublicConversation>();
  private readonly receipts = new Map<string, Receipt>();

  public async create(conversation: PublicConversation) {
    const existing = this.conversations.get(conversation.id);
    if (existing) return { conversation: { ...existing }, created: false };
    this.conversations.set(conversation.id, { ...conversation });
    return { conversation: { ...conversation }, created: true };
  }

  public async get(id: string) {
    const found = this.conversations.get(id);
    return found ? { ...found } : null;
  }

  public async update(
    id: string,
    change: Pick<PublicConversation, "status" | "assigneeType" | "assigneeId" | "updatedAt">,
  ) {
    const found = this.conversations.get(id);
    if (!found) return null;
    Object.assign(found, change);
    return { ...found };
  }

  public async beginReceipt(input: ReceiptInput): Promise<ReceiptStart> {
    const key = `${input.conversationId}\u0000${input.messageId}`;
    const existing = this.receipts.get(key);
    if (existing && existing.bodyHash !== input.bodyHash) return { kind: "conflict" };
    if (existing?.status === "done") return { kind: "done", response: existing.response };
    if (existing && existing.at >= input.staleBefore) return { kind: "in_progress" };
    this.receipts.set(key, { ...input, status: "in_progress" });
    return { kind: "started" };
  }

  public async completeReceipt(conversationId: string, messageId: string, response: unknown) {
    const receipt = this.receipts.get(`${conversationId}\u0000${messageId}`);
    if (receipt) Object.assign(receipt, { status: "done", response });
  }

  public async abandonReceipt(conversationId: string, messageId: string) {
    this.receipts.delete(`${conversationId}\u0000${messageId}`);
  }
}
