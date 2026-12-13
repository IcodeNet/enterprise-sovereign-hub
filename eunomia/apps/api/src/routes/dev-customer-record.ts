/**
 * The customer record (owner ask 2026-11-04: "how do I in the developer view
 * see the history of the conversations, the users goals etc."), developer
 * view only: what the server keeps about the signed-in customer, in one
 * place. The goal in force and every earlier version, the conversations
 * the server owns, and the requests to hand the customer to a person.
 *
 * Only the signed-in customer's own record is served: there is no customer
 * id in the path, so the developer sees another customer by signing in as
 * them, as the chat does. Off (404) wherever developer tools are off.
 */
import type { FastifyInstance } from "fastify";
import { authenticateRequest } from "../auth/auth.js";
import type { HandoffChannel, HandoffRequest } from "../care/handoff.js";
import type { Conversation, ConversationStore } from "../conversation/store.js";
import type { GoalReader, SavedGoal } from "../domain/goals-feature.js";

/** The newest conversations shown; older ones stay in the store. */
export const RECORD_MAX_CONVERSATIONS = 20;

export interface CustomerRecordDeps {
  goals: GoalReader;
  conversations: ConversationStore;
  handoff: HandoffChannel;
}

/**
 * A goal as the domain stored it: the core knows its id, version and
 * purpose; the rest (a savings goal's target, dates and so on) is shown as is.
 */
export type ShownGoal = SavedGoal & { readonly [field: string]: unknown };

export interface CustomerRecordView {
  customerId: string;
  goal: {
    current: ShownGoal | null;
    /** Every version, newest first, the one in force included. */
    versions: ShownGoal[];
  };
  conversations: Conversation[];
  /** All of the customer's conversations, when more were kept than are shown. */
  conversationCount: number;
  handoffs: HandoffRequest[];
  /** A part of the record that could not be read; the rest is still served. */
  unavailable: Array<"goal" | "conversations" | "handoffs">;
}

export function registerDevCustomerRecordRoutes(
  app: FastifyInstance,
  enabled: boolean,
  deps: CustomerRecordDeps,
): void {
  app.get(
    "/v1/dev/customer-record",
    { preHandler: authenticateRequest },
    async (request, reply) => {
      if (!enabled) return reply.status(404).send({ error: "not found" });
      const customerId = request.user.customerId;
      const unavailable: CustomerRecordView["unavailable"] = [];
      /** One store down (the goal database, say) leaves the other parts readable. */
      const read = async <T>(
        part: CustomerRecordView["unavailable"][number],
        load: () => Promise<T>,
        empty: T,
      ) => {
        try {
          return await load();
        } catch (error) {
          request.log.warn({ err: error, part }, "customer record: part unavailable");
          unavailable.push(part);
          return empty;
        }
      };
      const [current, history, conversations, handoffs] = await Promise.all([
        read("goal", () => deps.goals.current(customerId), null),
        read("goal", () => deps.goals.history(customerId), [] as SavedGoal[]),
        read(
          "conversations",
          () => deps.conversations.forCustomer(customerId),
          [] as Conversation[],
        ),
        read("handoffs", () => deps.handoff.forCustomer(customerId), [] as HandoffRequest[]),
      ]);
      const view: CustomerRecordView = {
        customerId,
        // The store's own records, passed through untouched (see ShownGoal).
        goal: {
          current: current as ShownGoal | null,
          versions: [...history].reverse() as ShownGoal[],
        },
        conversations: conversations.slice(0, RECORD_MAX_CONVERSATIONS),
        conversationCount: conversations.length,
        handoffs,
        unavailable: [...new Set(unavailable)],
      };
      return view;
    },
  );
}
