/**
 * One example call for each public route, shown in the rendered reference
 * (docs/public-api-reference.md). The renderer parses every example with the
 * route's own schemas and refuses one that does not fit, or that has a field
 * the schema does not know, so an example cannot drift from the API either.
 * Keyed "METHOD /path"; a route with no example, or an example for no
 * route, is an error. The values are made up: no real customer, partner or
 * account.
 */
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
  write_id: "w-51c2",
  write: "notice",
  status: "done",
  account_id: "acc-2",
  amount_minor_units: 50000,
  message: "Done: notice is given on £500.00 from your 95-day notice account.",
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
          intent: "account_question",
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
        write_id: "w-51c2",
        write: "notice",
        title: "Give notice",
        offer: "Give notice to withdraw from a notice account.",
        legend: "Account",
        options: [
          {
            account_id: "acc-2",
            account: "95-day notice account",
            line: "Balance £1,200.00",
            part: { min_minor_units: 100, max_minor_units: 120000, whole_minor_units: 120000 },
          },
        ],
        confirm_label: "Give notice",
        warning: "Notice cannot be cancelled once given.",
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
    call: "/public/v1/writes/w-51c2/confirm",
    body: { customer_id: "customer-001", account_id: "acc-2", amount_minor_units: 50000 },
    response: confirmedWrite,
  },
  "GET /public/v1/writes/{id}": {
    call: "/public/v1/writes/w-51c2?customer_id=customer-001",
    response: confirmedWrite,
  },
};
