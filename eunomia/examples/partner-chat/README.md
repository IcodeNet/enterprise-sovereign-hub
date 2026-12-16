# Partner chat example

A short, runnable example of a partner's server calling the Eunomia partner API
(`/public/v1`) through the SDK, `@eunomia/client`. It is one file,
[`src/main.ts`](src/main.ts), and it:

1. starts a conversation for the demo customer `customer-001` and sends one
   message, "What savings products do you have?" (a chat call);
2. prints the reply, its `outcome` and `intent`, and its **trace id** (the id
   Eunomia gives each answered message; quote it when you ask for help);
3. when the API answers "try again later" (`409`, `429` or `503`, marked
   retryable), waits the number of seconds in the `Retry-After` header (an HTTP
   header that says how long to wait) and sends the same call again, with the
   same ids, so the message is never answered twice. It tries at most 4 times.

Every value in it is demo data. No model is called, so running it is free.

## Run it

Start Eunomia and make a platform key and a grant for `customer-001`, as in
[the partner quick start](../../docs/partner-quick-start.md), steps 1 and 2. Then,
from the `eunomia/` folder:

```sh
EUNOMIA_URL=http://127.0.0.1:8787 EUNOMIA_PLATFORM_KEY=<the key from step 2> \
  pnpm --silent --filter @eunomia/example-partner-chat start
```

It prints something like:

```text
outcome: reply_served | intent: products
<the product list>
trace id: <the reply's trace id>
```

Running it again returns the same stored reply: the ids are fixed, and the API
answers a repeated id with what it stored.

## How it uses the SDK

It depends on the client as `"@eunomia/client": "workspace:*"` (this
workspace's own copy; the client is not published yet). Its `tsconfig.json`
points TypeScript at the client's source, so `pnpm typecheck` checks the example
against the client as it is today, without a build first.

**`Retry-After`.** The SDK's `EunomiaApiError` does not carry the `Retry-After`
header yet ([issue #185](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/185)
adds it). Until then the example passes its own `fetch` function to
`createEunomiaClient({ fetch })` and notes the header there; the `TODO(#185)` in
`src/main.ts` marks the code to replace.

## How CI checks it

[`apps/api/src/partner-chat-example.e2e.test.ts`](../../apps/api/src/partner-chat-example.e2e.test.ts),
part of `pnpm test`, starts the real API on `127.0.0.1` (the same way as the
SDK's end-to-end test, with in-memory key and grant stores and no model), runs
this example as its own Node.js process, and checks what it prints. The first
message is answered with the API's own "Try again shortly." `503` and
`Retry-After: 1`, so the test also checks that the example waits and retries,
and that the trace id it prints is the one the API stored for the turn. It adds
about 1.5 seconds to `pnpm test`.
