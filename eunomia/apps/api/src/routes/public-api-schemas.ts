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
  id: ExternalId.describe(
    "Your own id for the conversation, 1 to 256 characters. Starting again with the same id returns the conversation already started, so a retry is safe.",
  ),
  customer_id: CustomerId.describe(
    "Your id for the customer, 1 to 128 characters, compared exactly as sent. Your partner must have been allowed to act for this customer.",
  ),
  channel: z
    .enum(["web", "email", "api"])
    .describe("Where the customer is talking to you: web, email or api."),
  /** Echoed back; can hold personal data, so it is capped and goes with an erasure. */
  metadata: z
    .record(z.string(), z.unknown())
    .refine((value) => JSON.stringify(value).length <= MAX_METADATA_BYTES, {
      message: `metadata is over ${MAX_METADATA_BYTES} bytes`,
    })
    .describe(
      "Any JSON object of yours, up to 4,096 characters when written as JSON, returned as sent. It may hold personal data, so it is erased with the customer.",
    )
    .optional(),
});

export const AddMessage = z.strictObject({
  id: ExternalId.describe(
    "Your own id for this message, 1 to 256 characters. Sending the same id again returns the stored reply; the same id with a different body is refused.",
  ),
  body: z.string().min(1).max(2000).describe("What the customer wrote, 1 to 2,000 characters."),
});

export const AssignConversation = z.strictObject({
  assignee_type: z
    .enum(["agent", "person"])
    .describe(
      "person: one of your team takes over and the agent stops answering; agent: hand it back.",
    ),
  assignee_id: z
    .string()
    .min(1)
    .max(128)
    .describe("Your id for the person who takes over, 1 to 128 characters.")
    .optional(),
});

const STATUS_WORDS =
  "open: the agent answers; with_person: handed to one of your team, so the agent does not answer; finished: ended, no more messages.";

export const ConversationView = z.object({
  id: z.string().describe("Your id for the conversation, as you sent it."),
  customer_id: z.string().describe("Your id for the customer, as you sent it."),
  channel: z.string().describe("The channel you gave when you started it."),
  status: z.enum(["open", "with_person", "finished"]).describe(STATUS_WORDS),
  assignee_type: z
    .enum(["agent", "person"])
    .describe("Who is handling the conversation: the agent, or a person of your team."),
  assignee_id: z
    .string()
    .nullable()
    .describe(
      "The assignee id you sent with the last assignment, as you sent it; null when none is stored: you gave no id, or the agent handed the conversation to a person itself.",
    ),
  metadata: z.unknown().describe("Your metadata, as you sent it; null if you sent none."),
  created: z.string().describe("When it was started: an ISO 8601 date and time, in UTC."),
  updated: z.string().describe("When it last changed: an ISO 8601 date and time, in UTC."),
});

export const ConversationWithTurns = ConversationView.extend({
  turns: z
    .array(
      z.object({
        number: z
          .number()
          .int()
          .describe("The turn's place in the conversation: 1, 2, 3 and so on."),
        at: z.string().describe("When the turn was answered: an ISO 8601 date and time, in UTC."),
        message: z.string().describe("What the customer wrote."),
        reply: z.string().describe("What the agent answered."),
        intent: z.string().describe("What the agent took the message to be about."),
        trace_id: z.string().describe("The turn's trace id, to quote to support."),
      }),
    )
    .describe(
      "The turns kept, oldest first (a turn is one answered message). A turn whose record could not be saved is not listed, even though its reply was served.",
    ),
});

/**
 * A change the customer asked for (giving notice, reporting a missed bin), offered as a card for the
 * platform's own app to show (docs/public-api.md, Writes). Nothing is sent to
 * the platform's system until the customer's press is relayed to
 * POST /public/v1/writes/{write_id}/confirm.
 */
export const WriteRequestView = z
  .object({
    write_id: z
      .string()
      .describe(
        "The write's id: send the customer's press to POST /public/v1/writes/{write_id}/confirm.",
      ),
    write: z
      .string()
      .describe(
        "Which kind of change it is, as the installation names it (for example giving notice).",
      ),
    title: z.string().describe("The card's heading, to show as sent."),
    offer: z.string().describe("The card's text: what will happen if the customer confirms."),
    /** The heading over the choices: "Account" (giving notice), "Collection" (a missed bin). */
    legend: z
      .string()
      .describe(
        'The heading over the choices: "Account" (giving notice) or "Collection" (a missed bin).',
      ),
    options: z
      .array(
        z.object({
          /** The choice's id, sent back as account_id on confirm: an account, or a collection. */
          account_id: z
            .string()
            .describe(
              "The choice's id, sent back as account_id on confirm: an account, or a collection.",
            ),
          account: z.string().describe("The choice's name, to show."),
          line: z.string().describe("A line of detail under the name, to show."),
          /** Set when the bank allows notice on part of the balance, in pence; null: the whole only. */
          part: z
            .object({
              min_minor_units: z.number().int().describe("The smallest part allowed, in pence."),
              max_minor_units: z.number().int().describe("The largest part allowed, in pence."),
              whole_minor_units: z.number().int().describe("The whole balance, in pence."),
            })
            .nullable()
            .describe(
              "Set when the bank allows the change on part of the balance, with its limits; null: the whole only.",
            ),
        }),
      )
      .describe("The choices the customer picks one of."),
    confirm_label: z.string().describe("The words on the card's button."),
    /** Set when the platform cannot undo the change once made: show it on the card. */
    warning: z
      .string()
      .nullable()
      .describe(
        "Set when the change cannot be undone once made: show it on the card. Otherwise null.",
      ),
    expires: z
      .string()
      .describe(
        "Until when the card can be confirmed (15 minutes): an ISO 8601 date and time, in UTC.",
      ),
  })
  .describe(
    "A change the customer asked for, offered as a card for your app to show. Nothing is sent until you relay the customer's press to POST /public/v1/writes/{write_id}/confirm.",
  );

export const ConfirmWrite = z.strictObject({
  /** The customer the card was offered to; the platform vouches for it, as for messages. */
  customer_id: CustomerId.describe(
    "The customer the card was offered to. You vouch that this customer pressed the button.",
  ),
  account_id: z
    .string()
    .min(1)
    .max(64)
    .describe("The option the customer chose: its account_id from the card."),
  /** The part the customer chose, in pence; absent: the whole. */
  amount_minor_units: z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .describe("The part of the balance the customer chose, in pence. Leave it out for the whole.")
    .optional(),
});

export const WriteLookup = z.strictObject({
  customer_id: CustomerId.describe("The customer the card was offered to."),
});

export const WriteView = z.object({
  write_id: z.string().describe("The write's id."),
  write: z.string().describe("Which kind of change it is, as the installation names it."),
  /** done and refused are final; unconfirmed: no answer could be trusted, confirming again is safe. */
  status: z
    .enum(["offered", "sending", "done", "refused", "unconfirmed", "expired"])
    .describe(
      "offered: shown, not yet confirmed; sending: a confirmation is waiting for your system's answer; done and refused: final; unconfirmed: no answer could be trusted, so confirming again is safe; expired: too late, the customer asks again.",
    ),
  account_id: z
    .string()
    .nullable()
    .describe("The option that was confirmed; null while none has been."),
  amount_minor_units: z
    .number()
    .int()
    .nullable()
    .describe("The part that was confirmed, in pence; null for the whole or while none has been."),
  /** What to tell the customer, in the installation's words; null while nothing has happened. */
  message: z
    .string()
    .nullable()
    .describe(
      "What to tell the customer, in the installation's words; null while nothing has happened.",
    ),
  /** Whether confirming (again) would send: an offered card in time, or unconfirmed within 24 hours. */
  can_confirm: z
    .boolean()
    .describe(
      "Whether confirming (again) would send: true for an offered card in time, or an unconfirmed one within 24 hours.",
    ),
});

export const AgentMessage = z.object({
  conversation: z
    .object({
      id: z.string().describe("Your id for the conversation."),
      customer_id: z.string().describe("Your id for the customer."),
      status: z.enum(["open", "with_person", "finished"]).describe(STATUS_WORDS),
    })
    .describe("The conversation after this turn."),
  body: z.string().describe("The agent's reply, to show the customer as it is."),
  intent: z
    .string()
    .describe(
      "What the agent took the message to be about, for example balance, products, faq or write (the customer asked for a change; a card comes in write_request when one can be offered). New values may appear.",
    ),
  outcome: z
    .string()
    .describe(
      "What happened to the turn: reply_served (answered), input_blocked (the customer's message was refused), output_blocked (the agent's draft reply was held back), policy_denied (the request is not allowed), approval_checkpoint (it waits for a person's approval) or handed_to_person. Every one of these is a 200. New values may appear.",
    ),
  last_customer_message_id: z.string().describe("Your id for the message this reply answers."),
  trace_id: z.string().describe("The turn's trace id, to quote to support."),
  handoff: z
    .object({
      kind: z.string().describe("Why it was handed over, for example a complaint."),
      reference: z.string().describe("The reference the customer was given."),
    })
    .describe("Set when the agent handed the conversation to a person of your team.")
    .optional(),
  write_request: WriteRequestView.optional(),
});

export const PublicErrorBody = z.object({
  code: z.string().describe("The kind of failure: one of the codes in the error catalogue."),
  message: z.string().describe("What went wrong, for your developer; not for the customer."),
  details: z
    .record(z.string(), z.unknown())
    .describe(
      "More about the failure; new keys may appear. trace_id is the id to quote to support: a failed turn's own trace id, or else a random id made for that one request and kept only in the server's log. retryable is true when the same call may work if tried again. customer_message, when present, is safe to show the customer. The write routes also send write (the write's current state, shaped like the write response) with their two 409 failed_precondition replies, and part (min_minor_units and max_minor_units in pence, or null when only the whole is allowed) with the 400 reply about the amount.",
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
      "The customer pressed Confirm on a write's card; one request goes to your system, and its answer comes back",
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
