# Partner quick start: your first call to Eunomia

This guide takes a partner's developer from nothing to a first answered message
on a copy of Eunomia running on your own machine, in about ten minutes. Every
command can be copied as it is. It uses only demo and test values: the platform
key you make is a throwaway key in a throwaway local database, and no paid model
is called.

Words used below:

- **Partner** (or _platform_): the business that buys the agent, such as a
  savings platform or a council. Its own server calls Eunomia.
- **Customer**: the partner's own customer (a saver, a resident). The customer
  never calls Eunomia; the partner's server sends their messages.
- **Partner API**: the routes under `/public/v1`, described in
  [`docs/public-api.md`](public-api.md). This guide calls three of them.
- **Platform key**: the secret the partner's server sends with every call, in
  the `Authorization: Bearer <key>` header (HTTP's standard place for a sign-in
  token). It is shown once when it is made and stored only as a hash (a
  one-way fingerprint), so it cannot be read back. Each key has a _scope_, what
  it may be used for: a `runtime` key runs conversations (all of this guide); a
  `config` key is meant for configuration routes (none are shipped yet) and is
  refused on conversation routes.
- **Grant**: a record that a partner may act for one named customer. A new
  partner may act for nobody until its customers are granted to it.
- **Installation**: the copy of Eunomia serving one platform, with that
  platform's wording, FAQ and tools. The default installation, `eunomia`, is a
  savings platform.
- **Trace id**: a unique id Eunomia gives each answered message (and most
  errors). It ties the reply to the server's own records and logs; quote it
  when you ask for help.
- **SDK**: `@eunomia/client`, the small TypeScript library in
  `packages/client` that makes these calls for you.
- **Workspace**: the `eunomia/` folder of the repository, a pnpm workspace (one
  install for all its apps and packages, which can depend on each other).

Contents: [1. Start Eunomia](#1-start-eunomia-locally) ·
[2. Make a platform key and a grant](#2-make-a-platform-key-and-a-customer-grant) ·
[3. First call with curl](#3-a-first-chat-call-with-curl) ·
[4. The same call with the SDK](#4-the-same-call-with-the-sdk) ·
[5. Read the reply](#5-read-the-reply-and-its-trace-id) ·
[6. Common errors](#6-the-common-errors-and-what-to-do) ·
[Known issues](#known-issues)

## What you need first

- **Node.js 22** and **pnpm 11** (the package manager this workspace uses). Run
  `corepack enable` once if `pnpm` is missing: corepack ships with Node.js and
  supplies the exact pnpm version the workspace pins. See the
  [README, "Run it"](../README.md#run-it).
- **A PostgreSQL database** (version 16 or 17). The partner API exists only when
  Eunomia has a database, because keys and message receipts must survive a
  restart; without one every `/public/v1` route answers `404`. The easy way is
  `pnpm db:up`, which needs **Docker** and starts a local PostgreSQL on port
  5433. Any empty PostgreSQL database you can reach works as well.
- **curl**, for step 3.

No model key is needed. Do not set `OPENAI_API_KEY` or
`EUNOMIA_PRIMARY_CLASSIFIER` for this guide (see "No model is called" in step 5).

## 1. Start Eunomia locally

All commands run from the `eunomia/` folder of the repository, in one terminal
for the server and a second terminal for the calls.

**Terminal 1** (the server):

```sh
cd eunomia
pnpm install --frozen-lockfile   # installs exactly what pnpm-lock.yaml lists
pnpm db:up                       # local PostgreSQL in Docker, on 127.0.0.1:5433

# The development database's address, as in apps/api/.env.example. Use your own if you have one.
export EUNOMIA_DATABASE_URL=postgres://eunomia:eunomia-local-dev@127.0.0.1:5433/eunomia
# Who may sign in to the web chat routes: one published demo customer (README, "Run it").
export EUNOMIA_AUTH_TOKENS_JSON='{"demo-customer-001":{"customerId":"customer-001","role":"customer"}}'
# Which web address may call the API from a browser.
export EUNOMIA_ALLOWED_ORIGINS=http://localhost:3000
pnpm dev:api
```

This starts only the API (the server the partner calls), on port 8787. It is the
README's way to run the API on its own: `pnpm dev:api` needs the two
`EUNOMIA_AUTH_*`/`EUNOMIA_ALLOWED_ORIGINS` settings set in the same shell, or it
stops at start-up on purpose. The web chat is not needed for the partner API. If
you also want it, start with `pnpm dev -- --no-langfuse` instead (the README's
main way), with `EUNOMIA_DATABASE_URL` set first; it fills in the other two
settings itself and starts the web app on port 3000.

If port 8787 is taken on your machine, add `export PORT=8790` (or any free port)
before `pnpm dev:api`, and use that port in `EUNOMIA_URL` below.

**Terminal 2** (the calls). Check the server is ready:

```sh
cd eunomia
export EUNOMIA_DATABASE_URL=postgres://eunomia:eunomia-local-dev@127.0.0.1:5433/eunomia
export EUNOMIA_URL=http://127.0.0.1:8787
curl -sS "$EUNOMIA_URL/ready"; echo
```

You should see `"ready":true`, with the audit, approval and trace stores reported
as `ok (database)` (and `identity` and `accountData` as `ok`). A
`503` here means the server cannot reach the database yet: wait a few seconds
and try again.

## 2. Make a platform key and a customer grant

Still in terminal 2. The key tool, `platform-key`, talks to the database
directly, so it needs `EUNOMIA_DATABASE_URL` (set above). Its full usage:
`pnpm --filter @eunomia/api platform-key --help`.

```sh
# Make a runtime key (the kind the conversation routes need) for the partner "demo-partner",
# and keep its secret in this shell. The secret is printed once and cannot be read again.
export EUNOMIA_PLATFORM_KEY=$(pnpm --silent --filter @eunomia/api platform-key create \
  --name=quickstart-demo --partner=demo-partner \
  | sed -n 's/^Secret (shown once, store it now): //p')
echo "key starts with: ${EUNOMIA_PLATFORM_KEY:0:7}"   # eu_pk_ and one more character

# Allow the partner to act for the demo customer "customer-001".
pnpm --silent --filter @eunomia/api platform-key grant-customer \
  --partner=demo-partner --customer=customer-001
```

The grant prints `Partner demo-partner may now act for customer "customer-001".`
To see the keys: `pnpm --silent --filter @eunomia/api platform-key list` (it
shows each key's id, name, scope and partner, never the secret).

`--partner` is a short, stable id you choose for the partner (letters, digits
and hyphens). Keys of different partners never see each other's conversations.
Keep a real key only on the partner's server, never in a browser or in git.

## 3. A first chat call with curl

A conversation is started once, then messages are sent to it. **You choose the
ids** (your own conversation and message ids): sending the same id again is
safe and never runs anything twice.

```sh
# Start a conversation for the granted customer. 201 means created; 200 means it already existed.
curl -sS -X POST "$EUNOMIA_URL/public/v1/conversations" \
  -H "Authorization: Bearer $EUNOMIA_PLATFORM_KEY" \
  -H "Content-Type: application/json" \
  -d '{"id":"conv-quickstart-1","customer_id":"customer-001","channel":"web"}'
echo

# Send the customer's first message. The reply comes back in the response.
curl -sS -X POST "$EUNOMIA_URL/public/v1/conversations/conv-quickstart-1/messages" \
  -H "Authorization: Bearer $EUNOMIA_PLATFORM_KEY" \
  -H "Content-Type: application/json" \
  -d '{"id":"msg-1","body":"What savings products do you have?"}'
echo
```

The second call answers `200` with a body like this (shortened; your
`trace_id` differs):

```json
{
  "conversation": { "id": "conv-quickstart-1", "customer_id": "customer-001", "status": "open" },
  "body": "Here's what partner banks list on the platform; each bank sets its own rate and deposit limits:\nNorthfield Bank · Easy Access Saver: 4.1% (instant access, £1,000.00 to £250,000.00)\n...",
  "intent": "products",
  "outcome": "reply_served",
  "last_customer_message_id": "msg-1",
  "trace_id": "04f85819-89a7-44d6-abe9-e5972b5d4b2e"
}
```

Send exactly the same message again (same `id`, same `body`): you get the same
stored reply, and the response header `idempotent-replayed: true` says it was
not run twice. Add `-i` to the curl command to see the headers.

## 4. The same call with the SDK

`@eunomia/client` is **private**: it is proprietary to iCode.net Limited (see
[`LICENSE`](../LICENSE)) and not published, so it is not on npm and can only be used from inside this workspace (see
[`packages/client/README.md`](../packages/client/README.md)). Build it once,
then run this script from the `eunomia/` folder, in terminal 2 (it reads
`EUNOMIA_URL` and `EUNOMIA_PLATFORM_KEY` from step 1 and 2). It is plain
JavaScript fed to Node.js on standard input, so it leaves no file behind and
changes nothing in the workspace.

```sh
pnpm --silent --filter @eunomia/client build   # compiles packages/client/src to packages/client/dist

node --input-type=module <<'EOF'
import { createEunomiaClient, EunomiaApiError } from "./packages/client/dist/index.js";

const client = createEunomiaClient({
  baseUrl: process.env.EUNOMIA_URL, // the server's address, without /public/v1
  platformKey: process.env.EUNOMIA_PLATFORM_KEY, // keep it on your server, never in a browser
});

try {
  await client.startConversation({
    id: "conv-quickstart-sdk",
    customer_id: "customer-001",
    channel: "web",
  });
  const reply = await client.sendMessage("conv-quickstart-sdk", {
    id: "msg-1",
    body: "What savings products do you have?",
  });
  console.log("outcome:", reply.outcome, "| intent:", reply.intent);
  console.log(reply.body);
  console.log("trace id:", reply.trace_id);
} catch (error) {
  if (!(error instanceof EunomiaApiError)) throw error;
  console.error(`${error.status} ${error.code}: ${error.message} (trace id: ${error.requestId})`);
  process.exitCode = 1;
}
EOF
```

It prints `outcome: reply_served | intent: products`, the product list and the
trace id.

**In your own project inside this workspace**, add the client as a dependency
instead of importing from `dist/` by path: put
`"@eunomia/client": "workspace:*"` in that package's `dependencies`, run
`pnpm install`, and `import { createEunomiaClient } from "@eunomia/client"`.
[`examples/partner-chat`](../examples/partner-chat/README.md) is such a package,
ready to run: the same call, its trace id, and waiting for `Retry-After`, checked
by CI on every pull request.
TypeScript types come with the build (`packages/client/dist/index.d.ts`).

## 5. Read the reply and its trace id

The fields of a message reply:

| Field | What it means |
| --- | --- |
| `body` | The text to show the customer. |
| `outcome` | What happened to the message. `reply_served` is a normal answer. A refusal, such as `policy_denied` (the installation does not handle that kind of question) or a blocked message, is **also a `200`** with its own `outcome` and a reply to show: it is not an error, so do not resend it. |
| `intent` | What Eunomia understood the customer wanted, such as `products` or `balance`. |
| `conversation.status` | `open`; or `with_person` when the agent has handed the conversation to a person (then a `handoff` field carries the reference, and further messages are refused). |
| `last_customer_message_id` | Your message id, echoed back. |
| `trace_id` | The id of this answered message. Keep it with your own record of the message. |
| `write_request` | Present only when the customer asked for a change on their account (a "write"); show it as a card (see `docs/public-api.md`, "Writes"). |

**Using the trace id.** The same id appears in the conversation's history:

```sh
curl -sS "$EUNOMIA_URL/public/v1/conversations/conv-quickstart-1" \
  -H "Authorization: Bearer $EUNOMIA_PLATFORM_KEY"
echo
```

Each entry in `turns` (one per message answered) has its `trace_id`. On the
server, the API's log line for the message (`"msg":"chat turn served"`) carries
the same id as `traceId`, so an operator can find the turn from the id you
quote.

Every error reply carries a trace id too, in `details.trace_id` (with the SDK,
`error.requestId`). An error that happens while a message is being answered
carries that turn's own trace id: the customer's `429` ("You're sending
messages quickly."), the `503` "The turn could not be recorded.", and a turn
that fails or runs out of time. Every other error (`400`, `401`, `403`, `404`,
every `409`, the key's own `429` "This key is over its limit.", and the other
`503`s) gets a random id made for that one request. That id is written only to
the server's log, with the status and the reason, so an operator can find the
request from it, but it names no key, partner, customer or conversation. Quote
it, with the time and your own ids, when you ask for help.

**No model is called.** The partner API always writes the reply from the
evidence it found (the platform's data, or its FAQ, the list of frequently asked
questions and answers), by fixed rules: it has no live-model path yet. With no
model key set, working out what the customer wants also uses fixed rules (the
`/ready` call shows `openai` as `not configured`). So every call in this guide
is free, gives the same answer each time, and sends nothing outside your
machine. The products, rates and account figures are fictional demo data.

**Councils.** The default installation answers savings questions. A council
question such as "When is my bin collected?" gets `outcome: policy_denied` on
it, with a polite refusal. To try council questions, start the server with
`export EUNOMIA_INSTALLATION=brookfield` before `pnpm dev:api`: Brookfield is a
fictional district council installation that answers bins, council tax and
planning questions from its own FAQ. Give it a database of its own: a database
belongs to the first installation that starts on it, and another installation's
server refuses to start there (with a message saying so). For example, run
`create database eunomia_brookfield;` on the same PostgreSQL in any PostgreSQL
client, then end `EUNOMIA_DATABASE_URL` with `/eunomia_brookfield` instead of
`/eunomia` ([`docs/upgrading.md`](upgrading.md), section 7).

## 6. The common errors and what to do

Every error has the same JSON shape: `code` (a fixed word for the kind of
error), `message` (for you, the developer), and `details`, which may hold
`trace_id`, `retryable` (`true` when the same call may work if tried again) and
`customer_message` (safe to show the customer). Every error has a `trace_id`
(see step 5). With the SDK every error is thrown as an `EunomiaApiError` with
`status`, `code`, `retryable`, `requestId` (the trace id) and
`retryAfterSeconds` (the `Retry-After` wait in seconds, or `undefined` when the
reply had none).

`Retry-After` is an HTTP response header giving the number of seconds to wait
before trying again. Wait at least that long; when an error says retryable but
has no `Retry-After`, wait a second or two, and back off longer each time.

| Status and code | In plain English | What to do |
| --- | --- | --- |
| `401 unauthenticated` | "Who are you?" No key was sent, or the key is wrong, expired or revoked. | Check the `Authorization: Bearer <key>` header and the key's state with `platform-key list`. Do not retry with the same key. |
| `403 permission_denied` | "I know you, but this key may not do that." The key has the wrong scope: the conversation routes need a `runtime` key, and a `config` key is refused. | Use a runtime key (the default of `platform-key create`). |
| `404 not_found` | The conversation, write or customer does not exist **for your partner**. A customer that is not granted to your partner gets exactly this too, so a key cannot learn about another partner's customers. | Check the id, and that the customer is granted (`platform-key list-customers --partner=<id>`). |
| `409 already_exists`, "That message is being answered." with `Retry-After: 1` | The same message id is still being answered by an earlier call (two copies of one call arrived together, or your client retried too soon). It is retryable. | Wait for `Retry-After` and send **the same id and body** again: you then get the stored reply, with `idempotent-replayed: true`. Never send it under a new id, or the customer's message is answered twice. |
| `409 already_exists`, "That message id has another body." | You reused a message id for a different text. | Use a new id for a new message. |
| `409 failed_precondition` | The conversation is finished, or is with a person. | Start a new conversation, or reach the customer through your own team. |
| `429 resource_exhausted` with `Retry-After` | Too many calls. Either one customer has sent more than 30 messages in a minute (the reply's `customer_message` then says "You're sending messages quickly. Please wait a moment."), or the key itself has made more than 600 calls in a minute ("This key is over its limit."). | Wait the seconds in `Retry-After`, then send the same id again. Show the `customer_message` if there is one. |
| `503 unavailable` with `Retry-After` | Eunomia cannot do the job right now, usually because its database is unreachable ("Try again shortly.", `Retry-After: 5`) or the turn could not be recorded. Nothing was changed. | Wait for `Retry-After` and resend the same id. `/ready` answers `503` too until the database is back. |

**Try them yourself** (terminal 2; each prints the status line and the body):

```sh
# 401: no key.
curl -sS -i "$EUNOMIA_URL/public/v1/conversations/conv-quickstart-1" | sed -n '1p;$p'; echo

# 403: a config key on a runtime route.
CONFIG_KEY=$(pnpm --silent --filter @eunomia/api platform-key create \
  --name=quickstart-config --partner=demo-partner --scope=config \
  | sed -n 's/^Secret (shown once, store it now): //p')
curl -sS -i "$EUNOMIA_URL/public/v1/conversations/conv-quickstart-1" \
  -H "Authorization: Bearer $CONFIG_KEY" | sed -n '1p;$p'; echo

# 409 "being answered": three copies of one new message at the same moment.
# One gets 200; the others usually get 409 with retry-after: 1.
for copy in 1 2 3; do
  curl -sS -o /dev/null -w "%{http_code} " -X POST \
    "$EUNOMIA_URL/public/v1/conversations/conv-quickstart-1/messages" \
    -H "Authorization: Bearer $EUNOMIA_PLATFORM_KEY" -H "Content-Type: application/json" \
    -d '{"id":"msg-race","body":"What is my balance?"}' &
done; wait; echo

# 429: more than 30 messages for one customer in a minute.
for n in $(seq 1 32); do
  curl -sS -o /dev/null -w "%{http_code} " -X POST \
    "$EUNOMIA_URL/public/v1/conversations/conv-quickstart-1/messages" \
    -H "Authorization: Bearer $EUNOMIA_PLATFORM_KEY" -H "Content-Type: application/json" \
    -d "{\"id\":\"msg-burst-$n\",\"body\":\"What is my balance?\"}"
done; echo
```

The last loop ends in a run of `429`s; they clear within a minute. To see a
`503`, stop the database for a moment (`pnpm db:down`), send a message, then
start it again (`pnpm db:up`; your data is kept): the API answers again within
a few seconds of the database coming back.

**Retrying with the SDK.** A small helper that retries only what the API calls
retryable, waits as long as the API asks (`retryAfterSeconds`) or else backs
off, and keeps your ids so nothing runs twice:

```js
async function withRetry(call, tries = 4) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      if (!(error instanceof EunomiaApiError) || !error.retryable || attempt === tries) throw error;
      // The server's Retry-After when it sent one; otherwise 1 s, 2 s, 3 s.
      const seconds = error.retryAfterSeconds ?? attempt;
      await new Promise((resolve) => setTimeout(resolve, 1000 * seconds));
    }
  }
}

const reply = await withRetry(() =>
  client.sendMessage("conv-quickstart-sdk", { id: "msg-2", body: "What is my balance?" }),
);
```

The runnable example [`examples/partner-chat`](../examples/partner-chat/README.md)
goes one step further: it waits the seconds in `retryAfterSeconds`, 1 second
when the server sent no `Retry-After`, and never more than 30 seconds, so a very
long `Retry-After` cannot hold a request for an hour.

## Clean up

Stop the server with Ctrl+C in terminal 1. `pnpm db:down` stops the local
database (add nothing else: its data volume is kept for next time). To remove
the demo keys instead, revoke them: `pnpm --silent --filter @eunomia/api
platform-key revoke --key=<key id from platform-key list>`.

## Known issues

Found while testing this guide (16 December 2026):

- **Fixed since this guide was first tested.** Three gaps found while testing it
  were fixed by [#187](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/187)
  (issue [#185](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/185)):
  the SDK now gives `Retry-After` as `error.retryAfterSeconds`; every error reply
  now carries a trace id (a turn's failure keeps the turn's own, every other
  error gets a random id kept only in the server's log); and the `503` "Keys
  cannot be checked right now." now sends `Retry-After: 5` like the other `503`s.
  The runnable example ([`examples/partner-chat`](../examples/partner-chat/README.md))
  uses `retryAfterSeconds` too.
- **How this guide was tested.** Every command above was run in order, as
  written, in a fresh checkout with its own throwaway database, except three:
  `pnpm db:up` and `pnpm db:down` were not run, because the test machine had no
  Docker, so a separate local PostgreSQL 16 on another port stood in for them
  (and was stopped and started with PostgreSQL's own tool, `pg_ctl`, for the
  `503`); and `pnpm dev -- --no-langfuse` was not run, because ports 8787 and
  3000 were in use on that machine. The API was started with `pnpm dev:api` and
  `PORT` set to a free port, as step 1 describes. The SDK retry helper was run
  with three copies of one message at once: two got `409` "being answered",
  retried, and all three ended with the same stored reply. The Brookfield note
  in step 5 was run too.
