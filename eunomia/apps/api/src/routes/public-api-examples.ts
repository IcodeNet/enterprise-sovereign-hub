/**
 * One example call for each public route, shown in the rendered reference
 * (docs/public-api-reference.md). The renderer parses every example with the
 * route's own schemas and refuses one that does not fit, or that has a field
 * the schema does not know, so an example cannot drift from the API either.
 * Keyed "METHOD /path"; a route with no example, or an example for no
 * route, is an error. Write ids and write paths are also checked against the
 * routes' own UUID rule (read from routes/public-api.ts). The values are made
 * up: no real customer, partner or account; the card's words are the savings
 * domain pack's (domains/savings/pack.json, writes.giveNotice).
 */

/** A made-up write id, in the UUID form the write routes require. */
export const EXAMPLE_WRITE_ID = "5b0c1e9a-3f2d-4c7e-9a14-2d6f8b3e7c51";
export interface RouteExample {
  /** The path as called, with its id (and query) filled in. */
  call: string;
  body?: unknown;
  response: unknown;
}

const conversation = {
  id: "conv-7f3a",
  customer_id: "customer-001",
  channel: "web",
  status: "open",
  assignee_type: "agent",
  assignee_id: null,
  metadata: { app_version: "4.2.0" },
  created: "2026-12-01T09:30:00.000Z",
  updated: "2026-12-01T09:30:00.000Z",
};

const confirmedWrite = {
  write_id: EXAMPLE_WRITE_ID,
  write: "giveNotice",
  status: "done",
  account_id: "acc-2",
  amount_minor_units: 50000,
  message:
    "Notice given on 95-day notice account to withdraw £500.00. Your money will be available from 6 March 2027. Reference NTC-4821.",
  can_confirm: false,
};

export const ROUTE_EXAMPLES: Record<string, RouteExample> = {
  "POST /public/v1/conversations": {
    call: "/public/v1/conversations",
    body: {
      id: "conv-7f3a",
      customer_id: "customer-001",
      channel: "web",
      metadata: { app_version: "4.2.0" },
    },
    response: conversation,
  },
  "GET /public/v1/conversations/{id}": {
    call: "/public/v1/conversations/conv-7f3a",
    response: {
      ...conversation,
      updated: "2026-12-01T09:31:05.000Z",
      turns: [
        {
          number: 1,
          at: "2026-12-01T09:31:05.000Z",
          message: "When does my fixed-rate bond mature?",
          reply: "Your 2-year fixed-rate bond matures on 14 March 2027.",
          intent: "portfolio",
          trace_id: "3f9d2c1e-8b47-4a6e-9c0f-5d1e2a7b8c90",
        },
      ],
    },
  },
  "POST /public/v1/conversations/{id}/messages": {
    call: "/public/v1/conversations/conv-7f3a/messages",
    body: { id: "msg-0002", body: "Give notice on my notice account" },
    response: {
      conversation: { id: "conv-7f3a", customer_id: "customer-001", status: "open" },
      body: "Choose the account to give notice on, then press Give notice.",
      intent: "write",
      outcome: "reply_served",
      last_customer_message_id: "msg-0002",
      trace_id: "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
      write_request: {
        write_id: EXAMPLE_WRITE_ID,
        write: "giveNotice",
        title: "Give notice",
        offer:
          "Choose the account and press Give notice. Nothing is sent to your account until you do.",
        legend: "Account",
        options: [
          {
            account_id: "acc-2",
            account: "95-day notice account",
            line: "Withdraw the whole £1,200.00, or part of it: from £1.00 up to £1,200.00. It will be available from 6 March 2027.",
            part: { min_minor_units: 100, max_minor_units: 120000, whole_minor_units: 120000 },
          },
        ],
        confirm_label: "Give notice",
        warning: "Once notice is given, it can't be cancelled here.",
        expires: "2026-12-01T09:47:10.000Z",
      },
    },
  },
  "PUT /public/v1/conversations/{id}/assignee": {
    call: "/public/v1/conversations/conv-7f3a/assignee",
    body: { assignee_type: "person", assignee_id: "agent-desk-12" },
    response: {
      ...conversation,
      status: "with_person",
      assignee_type: "person",
      assignee_id: "agent-desk-12",
      updated: "2026-12-01T09:40:00.000Z",
    },
  },
  "PUT /public/v1/conversations/{id}/finish": {
    call: "/public/v1/conversations/conv-7f3a/finish",
    response: { ...conversation, status: "finished", updated: "2026-12-01T09:45:00.000Z" },
  },
  "POST /public/v1/writes/{id}/confirm": {
    call: `/public/v1/writes/${EXAMPLE_WRITE_ID}/confirm`,
    body: { customer_id: "customer-001", account_id: "acc-2", amount_minor_units: 50000 },
    response: confirmedWrite,
  },
  "GET /public/v1/writes/{id}": {
    call: `/public/v1/writes/${EXAMPLE_WRITE_ID}?customer_id=customer-001`,
    response: confirmedWrite,
  },
};
