/**
 * The public API's request and response shapes, in one place: the routes
 * validate with them and the published specification is generated from them,
 * so the two cannot disagree (docs/public-api.md).
 */
import { z } from "zod";

export const ExternalId = z.string().min(1).max(256);
/**
 * A customer id as the partner's server sends it: 1 to 128 characters, no NUL
 * character (PostgreSQL text cannot hold one, so it would fail later as a 500).
 * Compared exactly as sent: no trimming, case kept; `platform-key
 * grant-customer` takes it the same way.
 */
export const CustomerId = z
  .string()
  .min(1)
  .max(128)
  // The NUL is the point: it is the one control character refused.
  // oxlint-disable-next-line no-control-regex
  .regex(/^[^\u0000]*$/, { message: "customer_id must not contain a NUL character" });
const MAX_METADATA_BYTES = 4 * 1024;

export const StartConversation = z.strictObject({
  id: ExternalId,
  customer_id: CustomerId,
  channel: z.enum(["web", "email", "api"]),
  /** Echoed back; can hold personal data, so it is capped and goes with an erasure. */
  metadata: z
    .record(z.string(), z.unknown())
    .refine((value) => JSON.stringify(value).length <= MAX_METADATA_BYTES, {
      message: `metadata is over ${MAX_METADATA_BYTES} bytes`,
    })
    .optional(),
});

export const AddMessage = z.strictObject({
  id: ExternalId,
  body: z.string().min(1).max(2000),
});

export const AssignConversation = z.strictObject({
  assignee_type: z.enum(["agent", "person"]),
  assignee_id: z.string().min(1).max(128).optional(),
});

export const ConversationView = z.object({
  id: z.string(),
  customer_id: z.string(),
  channel: z.string(),
  status: z.enum(["open", "with_person", "finished"]),
  assignee_type: z.enum(["agent", "person"]),
  assignee_id: z.string().nullable(),
  metadata: z.unknown(),
  created: z.string(),
  updated: z.string(),
});

export const ConversationWithTurns = ConversationView.extend({
  turns: z.array(
    z.object({
      number: z.number().int(),
      at: z.string(),
      message: z.string(),
      reply: z.string(),
      intent: z.string(),
      trace_id: z.string(),
    }),
  ),
});

/**
 * A change the customer asked for (giving notice, reporting a missed bin), offered as a card for the
 * platform's own app to show (docs/public-api.md, Writes). Nothing is sent to
 * the platform's system until the customer's press is relayed to
 * POST /public/v1/writes/{write_id}/confirm.
 */
export const WriteRequestView = z.object({
  write_id: z.string(),
  write: z.string(),
  title: z.string(),
  offer: z.string(),
  /** The heading over the choices: "Account" (giving notice), "Collection" (a missed bin). */
  legend: z.string(),
  options: z.array(
    z.object({
      /** The choice's id, sent back as account_id on confirm: an account, or a collection. */
      account_id: z.string(),
      account: z.string(),
      line: z.string(),
      /** Set when the bank allows notice on part of the balance, in pence; null: the whole only. */
      part: z
        .object({
          min_minor_units: z.number().int(),
          max_minor_units: z.number().int(),
          whole_minor_units: z.number().int(),
        })
        .nullable(),
    }),
  ),
  confirm_label: z.string(),
  /** Set when the platform cannot undo the change once made: show it on the card. */
  warning: z.string().nullable(),
  expires: z.string(),
});

export const ConfirmWrite = z.strictObject({
  /** The customer the card was offered to; the platform vouches for it, as for messages. */
  customer_id: CustomerId,
  account_id: z.string().min(1).max(64),
  /** The part the customer chose, in pence; absent: the whole. */
  amount_minor_units: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
});

export const WriteLookup = z.strictObject({ customer_id: CustomerId });

export const WriteView = z.object({
  write_id: z.string(),
  write: z.string(),
  /** done and refused are final; unconfirmed: no answer could be trusted, confirming again is safe. */
  status: z.enum(["offered", "sending", "done", "refused", "unconfirmed", "expired"]),
  account_id: z.string().nullable(),
  amount_minor_units: z.number().int().nullable(),
  /** What to tell the customer, in the installation's words; null while nothing has happened. */
  message: z.string().nullable(),
  /** Whether confirming (again) would send: an offered card in time, or unconfirmed within 24 hours. */
  can_confirm: z.boolean(),
});

export const AgentMessage = z.object({
  conversation: z.object({
    id: z.string(),
    customer_id: z.string(),
    status: z.enum(["open", "with_person", "finished"]),
  }),
  body: z.string(),
  intent: z.string(),
  outcome: z.string(),
  last_customer_message_id: z.string(),
  trace_id: z.string(),
  handoff: z.object({ kind: z.string(), reference: z.string() }).optional(),
  write_request: WriteRequestView.optional(),
});

export const PublicErrorBody = z.object({
  code: z.string(),
  message: z.string(),
  details: z
    .record(z.string(), z.unknown())
    .describe(
      "More about the failure; new keys may appear. trace_id is the id to quote to support: a failed turn's own trace id, or else a random id made for that one request and kept only in the server's log. retryable is true when the same call may work if tried again. customer_message, when present, is safe to show the customer.",
    ),
});

export const PUBLIC_ROUTES = [
  {
    method: "post",
    path: "/public/v1/conversations",
    summary: "Start a conversation; the same id again returns it",
    body: StartConversation,
    response: ConversationView,
    success: "201",
  },
  {
    method: "get",
    path: "/public/v1/conversations/{id}",
    summary: "A conversation and its turns",
    response: ConversationWithTurns,
    success: "200",
  },
  {
    method: "post",
    path: "/public/v1/conversations/{id}/messages",
    summary: "A customer's message; the agent's reply comes back in the response",
    body: AddMessage,
    response: AgentMessage,
    success: "200",
  },
  {
    method: "put",
    path: "/public/v1/conversations/{id}/assignee",
    summary: "Pass the conversation to a person, or back to the agent",
    body: AssignConversation,
    response: ConversationView,
    success: "200",
  },
  {
    method: "put",
    path: "/public/v1/conversations/{id}/finish",
    summary: "End the conversation; finishing it twice is safe",
    response: ConversationView,
    success: "200",
  },
  {
    method: "post",
    path: "/public/v1/writes/{id}/confirm",
    summary:
      "The customer pressed Confirm on a write's card; one request goes to the platform's system, and its answer comes back",
    body: ConfirmWrite,
    response: WriteView,
    success: "200",
  },
  {
    method: "get",
    path: "/public/v1/writes/{id}",
    summary: "A write's state, for the customer named in the query (customer_id)",
    query: WriteLookup,
    response: WriteView,
    success: "200",
  },
] as const;
