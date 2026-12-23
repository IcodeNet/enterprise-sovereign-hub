# @eunomia/client

A small TypeScript client for the Eunomia public API (`/public/v1`, described in
[docs/public-api.md](../../docs/public-api.md)). It is for a platform's own
server: the business that buys the agent (a savings platform, a council) calls it
with a platform key. It has no runtime dependencies and uses the global `fetch`
(Node.js 22, the version CI tests it on; see `.nvmrc` at the workspace root).

**Licence status.** Proprietary to iCode.net Limited (owner decision, 20 Dec
2026; see [`LICENSE`](../../LICENSE)). The package is `private: true` and is not
published anywhere. Use it from this workspace only. Publishing it is a separate
owner decision (doc 22, "E12 packaging inventory", item 13).

## Install (from this workspace, for now)

Inside the `eunomia/` workspace, add it to another package's `package.json`:

```json
{ "dependencies": { "@eunomia/client": "workspace:*" } }
```

Then run `pnpm install` and build it with `pnpm --filter @eunomia/client build`
(or `pnpm -r build`). Its entry point is `dist/`, which the build makes.

## Use

The key's partner must first be allowed to act for each customer you name;
any other `customer_id` answers `404 not_found` (docs/public-api.md, "Customers
a partner may act for"). The operator of the installation runs, once per
customer:

```bash
pnpm --filter @eunomia/api platform-key grant-customer --partner=<your partner id> --customer=customer-001
```

```ts
import { createEunomiaClient, EunomiaApiError } from "@eunomia/client";

const client = createEunomiaClient({
  baseUrl: "https://agent.example.com", // the server's address, without /public/v1
  platformKey: process.env.EUNOMIA_PLATFORM_KEY!, // keep it on your server, never in a browser
});

// You choose the ids (your own conversation and message ids), so repeating a call is safe.
await client.startConversation({ id: "conv-1", customer_id: "customer-001", channel: "web" });
const reply = await client.sendMessage("conv-1", { id: "msg-1", body: "When is my bin collected?" });
console.log(reply.body);

const conversation = await client.getConversation("conv-1");
await client.finishConversation("conv-1");
```

Methods, one for each operation in the specification:

| Method | Request |
| --- | --- |
| `startConversation(body)` | `POST /public/v1/conversations` |
| `getConversation(id)` | `GET /public/v1/conversations/{id}` |
| `sendMessage(id, body)` | `POST /public/v1/conversations/{id}/messages` |
| `setAssignee(id, body)` | `PUT /public/v1/conversations/{id}/assignee` |
| `finishConversation(id)` | `PUT /public/v1/conversations/{id}/finish` |
| `confirmWrite(writeId, body)` | `POST /public/v1/writes/{id}/confirm` |
| `getWrite(writeId, { customer_id })` | `GET /public/v1/writes/{id}?customer_id=` |

Options: `baseUrl`, `platformKey`, and optionally `fetch` (your own `fetch`
function, for tests, a proxy or your own retries).

**Retries.** The API has no idempotency header. It uses the ids you send: the
same conversation id, or the same message id with the same body, returns what
was stored and runs nothing twice (see "Retries" in docs/public-api.md). So the
client adds nothing; reuse your ids when you retry.

A complete, runnable example (one chat call, the reply's trace id, and waiting
for `Retry-After` on "try again later" answers), which CI runs against the real
API on every pull request, is
[`examples/partner-chat`](../../examples/partner-chat/README.md).

## Errors

Any failure throws `EunomiaApiError`. It never contains the platform key.

```ts
try {
  await client.sendMessage("conv-1", { id: "msg-2", body: "Hello" });
} catch (error) {
  if (error instanceof EunomiaApiError) {
    error.status; // HTTP status, e.g. 429; 0 means the server could not be reached
    error.code; // the API's code, e.g. "resource_exhausted"; see docs/public-api.md, Errors
    error.body; // the API's whole error body ({ code, message, details }), if it sent one
    error.requestId; // quote this when asking for help (the body's details.trace_id)
    error.retryable; // true when the API says trying again may work
    error.operation; // the method that failed, e.g. "sendMessage"
    error.retryAfterSeconds; // seconds the API asked you to wait (its Retry-After header), or undefined
  }
}
```

`retryAfterSeconds` comes from the reply's `Retry-After` header, which the API
sends with the 409 "That message is being answered.", a 429 for a key or
customer over its limit, and the 503s that ask you to try again shortly (see
"Errors" in docs/public-api.md). The header may be a number of seconds or a
date; a date becomes the seconds from now until then, and 0 once it has
passed. A missing or unreadable header gives `undefined`, never a guess. A
simple retry: if `error.retryable`, wait `error.retryAfterSeconds ?? 1` seconds
(or your own backoff), then repeat the call with the same ids.

`requestId` is set for every error the API answers in its own shape, a 401
(a missing or invalid key) and a 403 (a key of the wrong scope) included: the
API sends a trace id with each.

Two codes come from the client itself, for answers the API did not give in its
own shape: `network_error` (no answer at all, status 0, the original error in
`cause`) and `unreadable_error` (an answer that was not the API's error JSON,
such as a gateway's error page). A refused customer message is not an error: it
is a normal reply with an `outcome` (docs/public-api.md, "A refusal is not an
error").

## What is generated

`src/generated/api.ts` is generated from `docs/public-api.openapi.json`: the
request and response types, and a table of every operation's method and path.
Everything else (`src/client.ts`, `src/errors.ts`) is written by hand. The
specification has no `operationId` fields, so the method names are listed in
`scripts/generate.mjs` (`OPERATION_NAMES`).

The generator uses only Node. It handles the JSON Schema that the API's own
schemas produce and stops with an error on anything it does not know, so a new
kind of schema is noticed rather than guessed.

## Regenerate

When the API changes: run `pnpm --filter @eunomia/api public-openapi` to refresh the
specification, then:

```bash
pnpm --filter @eunomia/client generate        # rewrites src/generated/api.ts
pnpm --filter @eunomia/client generate:check  # fails if the file is out of date
```

A new operation also needs a method in `src/client.ts` and a name in
`OPERATION_NAMES`. The test `src/drift.test.ts` fails, in CI too, if the
specification has a path and method with no client method, if the client has a
method the specification does not describe, or if the committed types are stale.

## Test and build

```bash
pnpm --filter @eunomia/client test       # unit and drift tests
pnpm --filter @eunomia/client build      # compiles src/ to dist/ (ES modules and .d.ts)
```

`apps/api/src/public-client.e2e.test.ts` starts the real API on `127.0.0.1` and runs
a partner flow through the built client, so build the client before running it.
