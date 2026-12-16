import { EunomiaApiError, isApiErrorBody, parseRetryAfter } from "./errors.js";
import {
  OPERATIONS,
  type ConfirmWriteBody,
  type ConfirmWriteResponse,
  type FinishConversationResponse,
  type GetConversationResponse,
  type GetWriteQuery,
  type GetWriteResponse,
  type OperationName,
  type SendMessageBody,
  type SendMessageResponse,
  type SetAssigneeBody,
  type SetAssigneeResponse,
  type StartConversationBody,
  type StartConversationResponse,
} from "./generated/api.js";

export interface EunomiaClientOptions {
  /** The server's address without the path, e.g. "https://agent.example.com". `/public/v1/...` is added for you. */
  baseUrl: string;
  /** The platform key (the secret shown once when the key was made). Keep it on your server, never in a browser. */
  platformKey: string;
  /** Your own fetch, for tests, proxies or retries. Defaults to the runtime's global `fetch`. */
  fetch?: typeof fetch;
}

/**
 * One typed method per operation in the public API. Each id you pass (the
 * conversation's, the message's) is your own, so repeating a call is safe: the
 * API answers a repeat with what it stored (docs/public-api.md, Retries).
 */
export interface EunomiaClient {
  /** Start a conversation; the same id again returns it. */
  startConversation(body: StartConversationBody): Promise<StartConversationResponse>;
  /** A conversation and its turns. */
  getConversation(id: string): Promise<GetConversationResponse>;
  /** A customer's message; the agent's reply comes back in the response. */
  sendMessage(id: string, body: SendMessageBody): Promise<SendMessageResponse>;
  /** Pass the conversation to a person, or back to the agent. */
  setAssignee(id: string, body: SetAssigneeBody): Promise<SetAssigneeResponse>;
  /** End the conversation; finishing it twice is safe. */
  finishConversation(id: string): Promise<FinishConversationResponse>;
  /** The customer pressed Confirm on a write's card. */
  confirmWrite(writeId: string, body: ConfirmWriteBody): Promise<ConfirmWriteResponse>;
  /** A write's state, for the customer named in the query. */
  getWrite(writeId: string, query: GetWriteQuery): Promise<GetWriteResponse>;
}

interface CallInput {
  id?: string;
  query?: Record<string, string>;
  body?: unknown;
}

const REQUEST_ID_HEADERS = ["x-request-id", "x-trace-id"];

export function createEunomiaClient(options: EunomiaClientOptions): EunomiaClient {
  if (options.baseUrl.trim() === "") throw new TypeError("baseUrl is required.");
  if (options.platformKey.trim() === "") throw new TypeError("platformKey is required.");
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const platformKey = options.platformKey;
  const doFetch = options.fetch ?? globalThis.fetch;
  if (typeof doFetch !== "function") {
    throw new TypeError("No fetch available: pass one in the options.");
  }

  /** The server's own words, with the key removed in case anything echoed it. */
  const clean = (text: string) => text.split(platformKey).join("[platform key]");

  async function call<T>(name: OperationName, input: CallInput = {}): Promise<T> {
    const operation = OPERATIONS[name];
    if (operation.path.includes("{id}")) {
      // Escaping leaves "", "." and ".." as they are, and a web address treats
      // those as "this folder" or "the folder above": refuse them outright.
      const id = input.id ?? "";
      if (id === "" || id === "." || id === "..") {
        throw new TypeError(`${name}: the id must not be empty, "." or "..".`);
      }
    }
    const path = operation.path.replace("{id}", encodeURIComponent(input.id ?? ""));
    const query = new URLSearchParams(input.query).toString();
    const url = `${baseUrl}${path}${query === "" ? "" : `?${query}`}`;
    const headers: Record<string, string> = {
      accept: "application/json",
      authorization: `Bearer ${platformKey}`,
    };
    if (input.body !== undefined) headers["content-type"] = "application/json";

    let response: Response;
    try {
      response = await doFetch(url, {
        method: operation.method,
        headers,
        ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      });
    } catch (error) {
      throw new EunomiaApiError({
        operation: name,
        status: 0,
        code: "network_error",
        message: "The server could not be reached.",
        cause: error,
      });
    }

    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (response.ok) return parsed as T;

    const headerId = REQUEST_ID_HEADERS.map((h) => response.headers.get(h)).find(Boolean);
    const retryAfterSeconds = parseRetryAfter(response.headers.get("retry-after"));
    if (isApiErrorBody(parsed)) {
      const traceId = parsed.details?.["trace_id"];
      throw new EunomiaApiError({
        operation: name,
        status: response.status,
        code: parsed.code,
        message: clean(parsed.message),
        body: parsed,
        requestId: typeof traceId === "string" ? traceId : (headerId ?? undefined),
        ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
      });
    }
    throw new EunomiaApiError({
      operation: name,
      status: response.status,
      code: "unreadable_error",
      message: "The server's answer was not in the API's error shape.",
      requestId: headerId ?? undefined,
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    });
  }

  return {
    startConversation: (body) => call("startConversation", { body }),
    getConversation: (id) => call("getConversation", { id }),
    sendMessage: (id, body) => call("sendMessage", { id, body }),
    setAssignee: (id, body) => call("setAssignee", { id, body }),
    finishConversation: (id) => call("finishConversation", { id }),
    confirmWrite: (writeId, body) => call("confirmWrite", { id: writeId, body }),
    getWrite: (writeId, query) => call("getWrite", { id: writeId, query }),
  };
}
