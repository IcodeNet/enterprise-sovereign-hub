/**
 * A partner's first chat call, through the SDK (@eunomia/client).
 *
 * What it shows:
 * 1. start a conversation for one customer and send one message (a chat call);
 * 2. read the reply and its trace id (the id to quote when asking for help);
 * 3. when the API says "try again later" (409, 429 or 503, marked retryable),
 *    wait the seconds in the `Retry-After` header (the SDK gives them as
 *    `error.retryAfterSeconds`; 1 s when missing, 30 s at most), then send the
 *    same call again with the same ids, so nothing runs twice (src/retry.ts).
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
import { withRetry } from "./retry.js";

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

const client = createEunomiaClient({ baseUrl, platformKey });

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
