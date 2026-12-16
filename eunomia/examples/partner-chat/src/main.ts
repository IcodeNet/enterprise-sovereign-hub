/**
 * A partner's first chat call, through the SDK (@eunomia/client).
 *
 * What it shows:
 * 1. start a conversation for one customer and send one message (a chat call);
 * 2. read the reply and its trace id (the id to quote when asking for help);
 * 3. when the API says "try again later" (409, 429 or 503, marked retryable),
 *    wait the number of seconds in the `Retry-After` header, then send the
 *    same call again with the same ids, so nothing runs twice.
 *
 * Run it against a local Eunomia (docs/partner-quick-start.md, steps 1 and 2):
 *
 *   EUNOMIA_URL=http://127.0.0.1:8787 EUNOMIA_PLATFORM_KEY=<your demo key> \
 *     pnpm --filter @eunomia/example-partner-chat start
 *
 * Every value here is demo data: customer-001 is a fictional customer, and the
 * conversation and message ids are made up. CI runs this file against a real
 * API on every pull request (apps/api/src/partner-chat-example.e2e.test.ts).
 */
import { createEunomiaClient, EunomiaApiError } from "@eunomia/client";

/** The server's address without /public/v1, and the platform key. Keep the key on your server. */
const baseUrl = process.env.EUNOMIA_URL ?? "http://127.0.0.1:8787";
const platformKey = process.env.EUNOMIA_PLATFORM_KEY ?? "";
if (platformKey === "") {
  console.error(
    "Set EUNOMIA_PLATFORM_KEY to a platform key (docs/partner-quick-start.md, step 2).",
  );
  process.exit(2);
}

/** Your own ids. Sending the same ids again returns the stored reply instead of a second answer. */
const CUSTOMER_ID = "customer-001";
const CONVERSATION_ID = "conv-example-partner-chat";
const MESSAGE_ID = "msg-example-1";
const QUESTION = "What savings products do you have?";

/** The statuses that can mean "try again later". Only those the API also marks `retryable` are retried. */
const TRY_AGAIN_STATUSES = new Set([409, 429, 503]);
const MAX_TRIES = 4;
/** Used when a retryable answer has no Retry-After header. */
const DEFAULT_WAIT_SECONDS = 1;

// TODO(#185): the SDK error does not carry Retry-After yet. Issue #185 adds it
// (as retryAfterSeconds); until then we pass our own fetch, which notes the
// header of the last answer. This example makes one call at a time, so "the
// last answer" is the one that failed.
let lastRetryAfter: string | null = null;
const fetchNotingRetryAfter: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  lastRetryAfter = response.headers.get("retry-after");
  return response;
};

const client = createEunomiaClient({ baseUrl, platformKey, fetch: fetchNotingRetryAfter });

/** Retry-After is a number of seconds here (the API never sends a date). */
function waitSeconds(header: string | null): number {
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : DEFAULT_WAIT_SECONDS;
}

/** Runs `call`; on a retryable 409, 429 or 503 waits as asked and runs it again, up to MAX_TRIES times. */
async function withRetry<T>(call: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const tryAgain =
        error instanceof EunomiaApiError &&
        error.retryable &&
        TRY_AGAIN_STATUSES.has(error.status) &&
        attempt < MAX_TRIES;
      if (!tryAgain) throw error;
      const seconds = waitSeconds(lastRetryAfter);
      console.log(
        `try again later: ${error.status} ${error.code}; waiting ${seconds} s (Retry-After), then sending the same call again`,
      );
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    }
  }
}

try {
  await withRetry(() =>
    client.startConversation({ id: CONVERSATION_ID, customer_id: CUSTOMER_ID, channel: "web" }),
  );
  const reply = await withRetry(() =>
    client.sendMessage(CONVERSATION_ID, { id: MESSAGE_ID, body: QUESTION }),
  );

  // `outcome` says what happened: reply_served is a normal answer. A refusal
  // (such as policy_denied) is also a normal reply to show, not an error.
  console.log(`outcome: ${reply.outcome} | intent: ${reply.intent}`);
  console.log(reply.body);
  // Keep the trace id with your own record of the message; quote it when asking for help.
  console.log(`trace id: ${reply.trace_id}`);
} catch (error) {
  if (!(error instanceof EunomiaApiError)) throw error;
  // requestId is the trace id, when the error has one (docs/partner-quick-start.md, step 5).
  console.error(
    `${error.status} ${error.code}: ${error.message} (trace id: ${error.requestId ?? "none"})`,
  );
  process.exitCode = 1;
}
