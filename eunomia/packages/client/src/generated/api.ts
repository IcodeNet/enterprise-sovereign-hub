// GENERATED from docs/public-api.openapi.json by scripts/generate.mjs. Do not edit by hand:
// change the API, regenerate the spec, then run `pnpm --filter @eunomia/client generate`.

/** The one shape every non-2xx response has (docs/public-api.md, Errors). */
export type ApiErrorBody = {
  "code": string;
  "message": string;
  "details": {
    [key: string]: unknown;
  };
};

/** Start a conversation; the same id again returns it (POST /public/v1/conversations) */
export type StartConversationBody = {
  "id": string;
  "customer_id": string;
  "channel": "web" | "email" | "api";
  "metadata"?: {
    [key: string]: unknown;
  };
};
export type StartConversationResponse = {
  "id": string;
  "customer_id": string;
  "channel": string;
  "status": "open" | "with_person" | "finished";
  "assignee_type": "agent" | "person";
  "assignee_id": string | null;
  "metadata": unknown;
  "created": string;
  "updated": string;
};

/** A conversation and its turns (GET /public/v1/conversations/{id}) */
export type GetConversationResponse = {
  "id": string;
  "customer_id": string;
  "channel": string;
  "status": "open" | "with_person" | "finished";
  "assignee_type": "agent" | "person";
  "assignee_id": string | null;
  "metadata": unknown;
  "created": string;
  "updated": string;
  "turns": Array<{
    "number": number;
    "at": string;
    "message": string;
    "reply": string;
    "intent": string;
    "trace_id": string;
  }>;
};

/** A customer's message; the agent's reply comes back in the response (POST /public/v1/conversations/{id}/messages) */
export type SendMessageBody = {
  "id": string;
  "body": string;
};
export type SendMessageResponse = {
  "conversation": {
    "id": string;
    "customer_id": string;
    "status": "open" | "with_person" | "finished";
  };
  "body": string;
  "intent": string;
  "outcome": string;
  "last_customer_message_id": string;
  "trace_id": string;
  "handoff"?: {
    "kind": string;
    "reference": string;
  };
  "write_request"?: {
    "write_id": string;
    "write": string;
    "title": string;
    "offer": string;
    "legend": string;
    "options": Array<{
      "account_id": string;
      "account": string;
      "line": string;
      "part": {
        "min_minor_units": number;
        "max_minor_units": number;
        "whole_minor_units": number;
      } | null;
    }>;
    "confirm_label": string;
    "warning": string | null;
    "expires": string;
  };
};

/** Pass the conversation to a person, or back to the agent (PUT /public/v1/conversations/{id}/assignee) */
export type SetAssigneeBody = {
  "assignee_type": "agent" | "person";
  "assignee_id"?: string;
};
export type SetAssigneeResponse = {
  "id": string;
  "customer_id": string;
  "channel": string;
  "status": "open" | "with_person" | "finished";
  "assignee_type": "agent" | "person";
  "assignee_id": string | null;
  "metadata": unknown;
  "created": string;
  "updated": string;
};

/** End the conversation; finishing it twice is safe (PUT /public/v1/conversations/{id}/finish) */
export type FinishConversationResponse = {
  "id": string;
  "customer_id": string;
  "channel": string;
  "status": "open" | "with_person" | "finished";
  "assignee_type": "agent" | "person";
  "assignee_id": string | null;
  "metadata": unknown;
  "created": string;
  "updated": string;
};

/** The customer pressed Confirm on a write's card; one request goes to the platform's system, and its answer comes back (POST /public/v1/writes/{id}/confirm) */
export type ConfirmWriteBody = {
  "customer_id": string;
  "account_id": string;
  "amount_minor_units"?: number;
};
export type ConfirmWriteResponse = {
  "write_id": string;
  "write": string;
  "status": "offered" | "sending" | "done" | "refused" | "unconfirmed" | "expired";
  "account_id": string | null;
  "amount_minor_units": number | null;
  "message": string | null;
  "can_confirm": boolean;
};

/** A write's state, for the customer named in the query (customer_id) (GET /public/v1/writes/{id}) */
export type GetWriteQuery = {
  "customer_id": string;
};
export type GetWriteResponse = {
  "write_id": string;
  "write": string;
  "status": "offered" | "sending" | "done" | "refused" | "unconfirmed" | "expired";
  "account_id": string | null;
  "amount_minor_units": number | null;
  "message": string | null;
  "can_confirm": boolean;
};

/** Each operation's method, path and parameters; the client builds its requests from this. */
export const OPERATIONS = {
  startConversation: {
    method: "POST",
    path: "/public/v1/conversations",
    successStatus: 201,
    pathParams: [],
    queryParams: [],
    hasBody: true,
  },
  getConversation: {
    method: "GET",
    path: "/public/v1/conversations/{id}",
    successStatus: 200,
    pathParams: ["id"],
    queryParams: [],
    hasBody: false,
  },
  sendMessage: {
    method: "POST",
    path: "/public/v1/conversations/{id}/messages",
    successStatus: 200,
    pathParams: ["id"],
    queryParams: [],
    hasBody: true,
  },
  setAssignee: {
    method: "PUT",
    path: "/public/v1/conversations/{id}/assignee",
    successStatus: 200,
    pathParams: ["id"],
    queryParams: [],
    hasBody: true,
  },
  finishConversation: {
    method: "PUT",
    path: "/public/v1/conversations/{id}/finish",
    successStatus: 200,
    pathParams: ["id"],
    queryParams: [],
    hasBody: false,
  },
  confirmWrite: {
    method: "POST",
    path: "/public/v1/writes/{id}/confirm",
    successStatus: 200,
    pathParams: ["id"],
    queryParams: [],
    hasBody: true,
  },
  getWrite: {
    method: "GET",
    path: "/public/v1/writes/{id}",
    successStatus: 200,
    pathParams: ["id"],
    queryParams: ["customer_id"],
    hasBody: false,
  },
} as const;

export type OperationName = keyof typeof OPERATIONS;
