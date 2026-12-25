# Platform tools: answering from the platform's own systems

Status: design 2026-11-15; build under way (see "Status" at the end).
Extraction fix 6 ("tool binding per platform") is the code side of it.

## Who is who

- **Customer**: the person asking ("what's my council tax balance?").
- **Platform**: the business that installs us (Brookfield District Council,
  Tidewell). It owns the customer's records and the systems holding them.
- **Platform system**: the platform's own HTTPS endpoint that holds one kind
  of record (council tax accounts, bin rounds, savings accounts).
- **Us**: the API server running the turn pipeline.
- **Tool**: one named read the pipeline may make, for example
  `getCouncilTaxBalance`. Its contract (input and output schemas) belongs to
  the domain; where it reads from belongs to the platform.

```
customer -> platform's app -> POST /public/v1/.../messages -> us
                                                     |
                               turn decides: tool getCouncilTaxBalance
                                                     |
             us -> signed HTTPS POST -> platform system (allowed host only)
                                                     |
             checked result -> verifiers -> reply -> platform's app -> customer
```

## The rules, in one list

1. **The domain names the tools, the platform binds them.** The pack lists
   each tool's input and output schema; `clients/<id>/tools.json` gives the
   endpoint for each. A tool the domain does not name cannot be bound.
2. **Code decides what to read, never the model.** The customer id comes
   from the conversation (set by the platform's key), never from the message
   or the model. The model never sees a URL, a host or a credential.
   Code also builds every tool's input, and a built-in tool refuses an input
   field its schema does not name (a `ToolContractError` on the input side,
   which names the check but never the field or its value), so a customer id
   or anything else slipped into a tool's input is refused, not ignored.
3. **A write only from the customer's press on a card.** Reads run in
   the turn; a write (giving notice) is offered as a card and sent only
   when the customer confirms it (see "Writes" below).
4. **Credentials live outside the repository.** `tools.json` names a secret
   (`"secret": "BROOKFIELD_TOOLS_SIGNING_KEY"`); the value is in the
   deployment's secret store. The value is never logged, traced, shown in
   the installation panel or sent to the model.
5. **Every request is signed** with that secret, in the same scheme as our
   webhooks will use: `Eunomia-Signature: t=<unix seconds>,v1=<HMAC-SHA256 of
   "t.body">`. The platform checks it and rejects anything older than five
   minutes. The customer id travels inside the signed body. This is the
   scheme `alerts/alert-guard.ts` already checks on incoming alerts, so one
   signing helper serves both directions. That check has no age limit
   today (`verifyLangfuseSignature` accepts any timestamp). The new helper
   (`platform/outbound.ts`, `verifySignedBody`) has the five-minute window;
   moving the alert check onto it waits until Langfuse's timestamp unit
   (seconds or milliseconds) is confirmed, so a working alert is not refused.
6. **We call only the hosts the platform registered**, over HTTPS, with
   certificate checks always on. See "Outbound safety".
7. **The result is checked before anything uses it**: the tool's output
   schema (the existing `defineTool` check), a size limit, and only the
   fields the schema names are kept. Anything else is dropped.
8. **Fail closed.** A timeout, an error status, a bad signature reply or a
   result that breaks the schema gives the existing "can't reach your
   account details" reply and the offer of a person. Never a guess, never
   the model filling the gap.
9. **Nothing from the platform system is stored by us beyond the turn**,
   except what the turn's reply already contains (stored as today, and
   erased with the customer).

## Outbound safety (server-side request forgery)

The risk: a wrong or hostile `tools.json`, or a DNS change, makes our server
call something on our own network (a cloud metadata address, the database,
Langfuse) and hand the answer back as a tool result.

- The host list is fixed when the installation loads; a URL is a registered
  base plus a fixed path template, never a URL built from model or customer
  text. Path values are only the tool's own checked inputs, percent-encoded.
- `https:` only; port 443 unless the file names another.
- The address is resolved by our own `lookup`, and every resolved address is
  checked against a block list before connecting: loopback, private ranges
  (10/8, 172.16/12, 192.168/16, fc00::/7), link-local (169.254/16, fe80::/10,
  which holds the cloud metadata address), carrier-grade NAT (100.64/10),
  unspecified and multicast. The socket connects to the checked address, so a
  second DNS answer cannot swap it (no time-of-check gap).
- No redirects are followed. A 3xx is a failure.
- Limits: connect 2 s, whole call 5 s, response 256 KB, JSON only
  (`content-type: application/json`). Every platform read made during a
  customer's turn also gets the turn's deadline (20 s): the record tools,
  the savings data reads (`listAccounts`, `listProducts`) and the reads that
  fill a write card. So a turn that runs out of time stops waiting on them.
  A write sent after the customer presses Confirm is not part of a turn: it
  keeps the 5 s limit only.
- Each tool call as a whole (built-in tools and record tools) also has its
  own time limit of 8 s (`TOOL_TIME_LIMIT_MS` in `packages/tools/src/kit.ts`).
  It sits above the 5 s request limit, so a slow platform fails with that
  request's `timeout` first, and two tries still fit inside the 20 s turn
  deadline. A call past it fails like a platform that does not answer: the
  read is retried once, then the turn ends as `tool_unavailable` (the
  customer is told their details cannot be reached right now and that
  nothing has changed, and may try again).
- Built on Node's own `node:https` and `node:net` (`BlockList`): no new
  dependency.
- For local development and tests only, one setting allows a loopback
  address for a named host. It cannot be set together with a production
  deployment flag, and the installation panel shows it in red.

## Data handling

- Traces follow the rule every tool already follows
  (`trace/langfuse-telemetry.ts`, `trace/trace-mask.ts`): the input and the
  checked output are recorded after masking, so personal fields (address,
  postcode, names, account numbers) and credential fields (any name ending
  in secret, token, password, API key, signature or cookie, ignoring case,
  dashes and underscores) are replaced and money amounts
  stay readable, because a trace that hides the figures cannot show why a
  reply was wrong. Only the checked output is recorded, so a field the
  platform sent but the schema does not name never reaches a trace. Added
  for platform tools: the host (not the path), the HTTP status and the time.
  Never the request headers (the signature) or the secret. The API's logger
  hides the same field names as the trace mask (it calls the trace mask's
  `isMaskedKey`), at any depth and ignoring case, in logged objects, errors
  (including those inside an AggregateError), class instances, fields bound
  with `log.child` and objects passed as `%j`/`%o` message arguments (a
  credential inside a message string itself is not caught), and its pino
  `redact` list also covers the `authorization`,
  `cookie`, `set-cookie`, `x-api-key` and `eunomia-signature` headers
  (`trace/log-redaction.ts`).
- The platform's reply is personal data under the platform's control; we are
  its processor. Erasure already removes our copies; nothing new is kept.

## `tools.json`, example

```json
{
  "version": 1,
  "secret": "BROOKFIELD_TOOLS_SIGNING_KEY",
  "hosts": ["records.brookfield.example"],
  "tools": {
    "getCouncilTaxBalance": {
      "url": "https://records.brookfield.example/v1/council-tax/balance"
    }
  }
}
```

The setup check fails, and the installation panel says why, if: a tool is
not one the domain names; a URL's host is not in `hosts`; a URL is not
`https:`; the secret's name is missing or the secret is not set.

## Tests that must exist before it ships

- Each blocked range refused, including a host whose DNS answer is private
  and the IPv4-mapped form (`::ffff:127.0.0.1`; Node 26's `BlockList`
  blocks it when the IPv4 range is listed, checked 2026-11-15).
- A redirect, a slow reply, an oversized reply, a non-JSON reply: each fails
  closed with the customer reply above.
- A result with an extra field: the field never reaches the model.
- The signature: the platform-side check in the fictional Brookfield system
  passes, a changed body or an old timestamp fails.
- The model cannot make the tool read another customer (the customer id in
  the request is the conversation's, whatever the message says).
- The cross-client leak test: Brookfield's conversation never calls
  Tidewell's host.

## Order of build

1. Domain contract: councils pack names `getCouncilTaxBalance` with its
   schemas; the classifier routes balance questions to it.
2. `tools.json` loading and its setup check; panel row.
3. The outbound client (rules 5 and 6 and the limits) with its tests.
4. A fictional Brookfield records server for tests and local runs.
5. Through the turn and the public API; FAQ eval gains a balance row.
6. Then the bin-day-by-address tool, which closes the second eval miss.

## Not decided (owner)

- Whether a platform may choose to receive the customer's own sign-in token
  passed through (OAuth token exchange, so the platform enforces what the
  customer may see) instead of, or as well as, the signed customer id.
- Whether a platform that cannot accept inbound calls may answer through a
  webhook instead (we send the request, they post the result back).

## Status

| Step | What | State |
|---|---|---|
| 1 | Domain contract: the core `record` intent; `records` in the pack (phrases, fields, reply wording); councils `getCouncilTaxBalance` | Done 2026-11-15 |
| 2 | `tools.json` loading, setup check, panel row | Done 2026-11-15 |
| 3 | Outbound client: signing, host list, address checks, limits | Done 2026-11-15 |
| 4 | Fictional Brookfield records server | Done 2026-11-15 |
| 5 | Through web chat and the public API | Done 2026-11-15 |
| 6 | Bin day by address | Done 2026-11-15 |

Step 1, as built (`apps/api/src/domain/records.ts`): the pack's phrases
pick the record tool, and only among tools the platform has bound; an
unbound tool is never offered (its question goes to the FAQ as before,
because "I can't reach your account details right now" about a system that
was never connected would be untrue). A bound tool that fails gets one retry
and then that reply; an answer that breaks the pack's fields is not retried
and shows no figure. Each record tool has its own circuit breaker. The reply
is the pack's wording filled from the checked fields; a part naming a field
the answer lacks is left out. The reply wording is a draft for the owner.

Steps 2 and 3, as built (`apps/api/src/platform/tool-bindings.ts`,
`outbound.ts`): `tools.json` is read once per process; a file that fails
binds nothing and the panel's "Platform systems" row lists why. Requests are
`POST` with `{ "tool", "customer_id" }` signed in `Eunomia-Signature`. Local
development maps a registered host to a loopback address over plain HTTP
with `EUNOMIA_TOOLS_LOCAL_HOSTS=records.brookfield.example=127.0.0.1:8790`;
refused in production, shown in red on the panel. Tested: every blocked
range including `localhost` by name and `::ffff:127.0.0.1`; a redirect, a
500, HTML, broken JSON, an oversized and a silent answer each fail closed;
the platform side's check passes on our request and fails on a changed body,
a wrong secret or a timestamp older than five minutes.

Steps 4 and 5, as built: `clients/brookfield/tools.json` binds
`getCouncilTaxBalance`; `clients/brookfield/records/council-tax.json` holds
fictional accounts for the in-area test residents; `apps/api/src/dev/records-server.ts`
is the platform's side (refuses an unsigned, stale or wrong-tool request,
answers only the customer in the signed body). Without
`BROOKFIELD_TOOLS_SIGNING_KEY` set, nothing is connected and the panel says
why (today's local default). To run it locally:

```
export BROOKFIELD_TOOLS_SIGNING_KEY=<32+ random characters, same in both>
pnpm --filter @eunomia/api records:brookfield            # 127.0.0.1:8790
EUNOMIA_INSTALLATION=brookfield \
EUNOMIA_TOOLS_LOCAL_HOSTS=records.brookfield.example=127.0.0.1:8790 pnpm dev
```

With `EUNOMIA_DATABASE_URL` set (for example from the [partner quick-start](partner-quick-start.md),
section 2), give Brookfield a database of its own: a database belongs to the
first installation that starts on it, and another installation's server
refuses to start there with a message saying so. For example, run
`create database eunomia_brookfield;` on the same PostgreSQL in any
PostgreSQL client and end `EUNOMIA_DATABASE_URL` with `/eunomia_brookfield`
([`upgrading.md`](upgrading.md), section 7).

Tested end to end (`platform/platform-records.test.ts`): Alex (band C) gets
"You have £842.50 left to pay on your council tax this year (band C). Your
next instalment of £168.50 is due on 1 December 2026."; Jamie, who owes
nothing, gets no instalment sentence; an out-of-area resident still gets the
out-of-area reply; a public API conversation gets the same answer. Live
check 2026-11-15: the script on a spare port answered 401 unsigned and 200
signed. The Scenario Player's council set gained two balance questions. Not
done: a balance row in the FAQ turn eval (that eval scores FAQ passages, and
a record answer has none); a record eval belongs with step 6.

Step 6, as built: `getBinDay` in the councils pack (collection day, next
collection and its date). We send the customer id only; the council's system
finds the address from its own record, so no address leaves us. Its phrases
leave a missed or reported collection to the FAQ ("How do I report a missed
bin collection?" is never a lookup). Brookfield's fictional rounds are in
`clients/brookfield/records/bin-day.json`. Alex now gets "Your bins are
collected every Tuesday. The next collection is recycling on 17 November
2026." where the FAQ could only say to look it up by postcode. The FAQ turn
eval still counts that question as partly answered, because the eval runs
without the records system connected and scores FAQ passages.

## Open after step 6

- Owner: the reply wording (a draft), and whether a platform may pass the
  customer's own sign-in token through instead of the signed customer id.
- The record eval (2026-11-18): `pnpm eval:record-turns --installation=brookfield
  --failures` asks `clients/brookfield/datasets/record-turns.jsonl` through the
  real turn against the records server on loopback, once with the system up and
  once stopped. Expected figures come from the records files and are formatted
  by the scorer itself (`apps/api/src/scoring/record-row.ts`). Rows are split
  (docs/scenario-player-loop.md): dev 24, held-out 24 (written without the
  phrases or the dev rows; counted, never listed), regression 3. First run,
  pinned in `record-turn-suite.test.ts`: dev 14 of 16 record questions and 6 of
  8 kept away; held-out 6 of 14 and 9 of 10; regression 3 of 3; no leak; with
  the system stopped, every routed record question got the "can't reach" reply
  and no figure. Dev misses: "Am I behind on my council tax?" and "What council
  tax band is my home in?" reach the FAQ; "council tax I owe from my previous
  address" and "bin collection over Christmas" wrongly reach a record tool. The
  held-out gap says the phrases fit the rows they were written beside; widening
  them by hand will not close it. Still open: the same rows against the live
  classifier.
- The alert check onto `verifySignedBody` once Langfuse's timestamp unit is
  confirmed.
- Savings: its tools still read the sample data; moving them behind the same
  binding is the rest of fix 6. The protection rule is already domain data
  (`domains/savings/protection-rule.json`, 2026-11-26). See "Savings behind
  a binding" below.

## Savings behind a binding (design, 2026-11-26)

The savings tools apply our rules (protection shares, rate history, interest
paid, when money is available, the spread) over data. A platform should send
the data, never the answers, so the rules stay tested in one place and a
platform builds two reads instead of seven tools:

- `listAccounts` for the signed customer id: their accounts, in the shape of
  `domains/savings/sample-data/accounts.json`;
- `listProducts`: the products partner banks list, in the shape of
  `products.json`.

**Binding, built 2026-11-26:** the savings pack lists its data reads
(`dataReads.reads`: `listAccounts`, `listProducts`), and a platform binds
them in `clients/<id>/tools.json` like a council binds a record tool (same
hosts, secret, signing and outbound safety), both or neither. Each turn
reads both, signed for the signed customer, on the first tool call that
needs them, and shares the store with its other calls. `listAccounts`
returns `{ accounts, coHolderTotals }`, `listProducts` returns
`{ products }`; `platformSavingsData` checks them like the sample files,
plus: every account is held by the signed customer, and every co-holder
has a total. A reply that fails makes the tool fail closed (ids only in the
error, never a balance); fields the schemas do not name are dropped. The
installation panel names the platform's host as the tools' data. Today no
savings platform binds them, so every tool still reads the sample data.

Built so far: every savings tool reads through one per-turn store
(`savingsStore` in `packages/tools/src/mock-store.ts`), given to the tools as
`ToolContext.savings`; without it they read the sample data, as today. The
protection rule and the built-in passages are the core's and never come
from a platform.

**Joint accounts (owner, 2026-11-26):** the platform sends, with the
signed customer's accounts, each other holder's own total at the bank of
each joint account (`coHolderTotals`: their sole balances plus their share
of joint ones). The coverage check uses it and never shows it: the
customer reads only whether each holder stays within the limit. Store data
with totals reads them (`holderShareAtBank`); a missing one throws, so the
check fails closed. `coHolderTotalProblems` lists what a platform's reply
must hold (a total for every co-holder at each joint account's bank, once,
never below their share of that account), for the binding to refuse a
reply that fails. The sample data sends none and works the totals out from
its own accounts, as before.

**Interest credited, built 2026-11-26:** `listAccounts` may also return
`interestCredits`, `[{ accountId, month: "YYYY-MM", minorUnits }]`, the
interest the platform actually paid in. When it is sent it is the record:
the interest chart shows those figures, and a month with no credit for an
account shows nothing paid (an account that pays yearly credits once a
year). Each credit must be for one of the accounts sent, once per account
and month, or the reply is refused. Without it, interest is worked out
from each account's rate history, as before.

Open:

- Writes, with a confirmation step: built 2026-11-27 for giving notice
  (see "Writes, as built" below).

### Writes: a proposal (2026-11-26; decided 2026-11-27)

What a write is: a change the platform makes to the customer's money or
account, such as giving notice on a notice account. The model never makes
one; it can only lead to the same card a customer could open themselves.

1. **The pack names its writes**, like its record tools: a name, the
   fields it needs, the wording of the confirmation and of the result.
   Savings would start with one ("give notice on this account"), because
   it moves no money.
2. **The customer confirms on a card**, never in free text: the card shows
   the exact account and what will happen, filled from the platform's own
   data for this turn, and nothing is sent until they press Confirm. The
   consent card for a spread already works this way.
3. **One signed request per confirmation**, to the platform's own endpoint
   bound in `tools.json`, with an idempotency key, so a double press or a
   retry cannot give notice twice.
4. **The platform's answer is the result**: done (with its reference) or
   refused (with its reason). The customer is told exactly that; a timeout
   says "we could not confirm this happened, please check before trying
   again", never "done".
5. **Every write is recorded** (who, what, when, the platform's
   reference), like approvals today; the policy treats it as
   `sensitive`, and the input guards run first, as on every turn.

Decided by the owner, 2026-11-27:

- **The first write is "give notice on a notice account"**, for savings.
  Nothing else is built until it works end to end.
- **No reviewer: the customer's confirmation is enough.** The customer
  asked for it and it is their own money; a spread needs a reviewer
  because the assistant proposed it. If a platform cannot cancel a notice
  once given, the card says so before Confirm.
- **Councils use the same path**: the councils pack names its own writes
  (reporting a missed bin, say) and the core runs them the same way.
  Decided 2026-11-28: the first is reporting a missed bin, and the
  council's own system says until when each collection may be reported
  (see "A council's write: a missed bin" below).

### Writes, as built (2026-11-27)

Giving notice, end to end:

```
customer: "Give notice on my notice account"
  -> turn: the pack's phrases ask for giveNotice, and the platform bound it
  -> card: the customer's notice accounts, from the platform's own data,
     recorded as "offered" (nothing sent)
customer presses "Give notice" on the card
  -> POST /v1/writes/<writeId>/confirm { accountId, amountMinorUnits? }
                                                        (signed-in customer only)
  -> one signed POST to the platform:
     { tool: "giveNotice", customer_id, account_id, idempotency_key: <writeId>,
       amount_minor_units? }                  (present only for part of the balance)
  <- { status: "done", reference, availableOn?, amountMinorUnits? }
     | { status: "refused", reason }
  -> the card shows that answer, in the pack's words
```

- **Layers.** The core knows which writes exist (`domain/writes.ts`,
  `WRITE_KINDS`) and what each card offers (`writes/kinds.ts`); the
  savings pack names `giveNotice` with its phrases and wording (a draft
  for the owner); `clients/<id>/tools.json` binds its endpoint, with
  `"undoable": true` only if the platform can cancel a notice once given.
  Without it the card says "Once notice is given, it can't be cancelled
  here."
- **The card's accounts are the platform's own.** A write binds only with
  the domain's data reads, so a platform cannot show the sample accounts
  on a card that acts on real ones. A question about notice ("How much
  notice do I need to give?", "Can I give notice online?") is not a
  request and goes to the FAQ; the phrases are tested both ways.
- **Only a press confirms.** Typing "yes, do it" is a new turn; the confirm
  route accepts the card's own customer only (another customer: 404; a
  reviewer: 403) and only an account the card offered. A card can be
  confirmed for 15 minutes (`OFFER_TTL_MS`); after that the customer is
  asked to ask again, so the accounts are read fresh.
- **One request per press, once.** The write's id is the idempotency key.
  A second press, or two at the same moment (one server: a queue; several:
  a Postgres update that applies only if the status and attempt count are
  as read), sends nothing more and shows the same answer.
- **Never "done" without the platform saying so.** A timeout, an error
  status, a reply that breaks the schema, or a server stopped mid-request
  (a "sending" record older than 30 s) is "unconfirmed": "We could not
  confirm that notice was given on … Please check your account before
  trying again." Trying again sends the same key, for the same account
  only, for 24 hours (`RETRY_WINDOW_MS`). **A platform must keep a key at
  least 24 hours and answer a repeated key with its first answer.**
- **Part of the balance, where the bank allows it (2026-11-27).** Each
  bank says so in its product: `partialNotice: { minWithdrawalMinorUnits,
  minRemainingMinorUnits }` in pence (the smallest part, and what must
  stay in the account); no `partialNotice`, the whole only. The card then
  asks "the whole, or part of it?", with the bank's limits ("from
  £1,000.00 up to £64,000.00" on £65,000 with £1,000 left in), and the
  pack's `optionPart` line; a pack without `optionPart` offers the whole
  only. The API checks the amount again (outside the limits, or a part
  the card did not offer: 400, nothing sent), and the whole typed as an
  amount is sent as the whole. **A platform that receives
  `amount_minor_units` must answer "done" with `amountMinorUnits` equal to
  it**; a "done" that does not is unconfirmed, never done, because it
  could have been notice on the whole. A retry must be the same account
  and the same amount (409 otherwise). The fictional data gives the
  90-Day Notice Saver these terms (`mock-data-2026-11-27.1`).
- **The platform's answer is the result.** "done" needs a reference
  (letters, digits, `-`, `_`, `/`, up to 64); its `availableOn`, when sent,
  replaces ours. "refused" shows the platform's reason as written (one
  plain line, up to 200 characters). Fields the schema does not name are
  dropped.
- **Recorded.** Each write (`writes/store.ts`: who, which account, when,
  each attempt, the platform's answer and what the customer was told) is
  kept in Postgres (`platform_writes`) or `data/writes.json`, and erased
  with the customer. The turn's trace shows the card as the customer saw
  it. The policy treats a write as `sensitive`, no reviewer.
- **Where it is offered.** Web chat shows the card itself. The public API
  (2026-11-27) returns the card in the message's reply for the platform's
  own app to show, and the platform's server relays the customer's press
  to `POST /public/v1/writes/{id}/confirm` (docs/public-api.md, Writes).
  The inbound channels (email) pass no writes: they cannot show a card, so
  there a request to give notice goes on as before.
- **Tested.** `writes/give-notice.test.ts` runs the real chat and confirm
  routes against the fictional savings platform (`dev/savings-platform.ts`)
  on loopback: card, one signed request, double and simultaneous presses,
  a lost answer then a retry with the same key (one notice given), a
  platform down, a refusal, another customer, an account not offered, no
  notice account, questions that are not requests; and for a part: the
  part sent and named in the reply, the whole typed as an amount, amounts
  outside the bank's limits (nothing sent), a "done" without the part
  (unconfirmed), a retry with another amount (409). `writes/service.test.ts`
  covers expiry, a stopped server and the retry window on a test clock,
  a bank that allows no part and a pack with no wording for one;
  `writes/postgres-write-repository.test.ts` two servers pressing at once;
  `tests/playwright/write-card.spec.ts` the card in the browser. Live check
  2026-11-27: Tidewell with its platform on loopback, two presses at once
  gave one notice ("Reference NTC-DF6F06AD"), and the balance came from
  the platform's own data.
- **Run it locally:**

```
export TIDEWELL_TOOLS_SIGNING_KEY=<32+ random characters, same in both>
pnpm --filter @eunomia/api records:tidewell              # 127.0.0.1:8791
EUNOMIA_INSTALLATION=tidewell \
EUNOMIA_TOOLS_LOCAL_HOSTS=platform.tidewell.example=127.0.0.1:8791 pnpm dev
```

With `EUNOMIA_DATABASE_URL` set (for example from the [partner quick-start](partner-quick-start.md),
section 2), give Tidewell a database of its own: a database belongs to the
first installation that starts on it, and another installation's server
refuses to start there with a message saying so. For example, run
`create database eunomia_tidewell;` on the same PostgreSQL in any
PostgreSQL client and end `EUNOMIA_DATABASE_URL` with `/eunomia_tidewell`
([`upgrading.md`](upgrading.md), section 7).

### A council's write: a missed bin (2026-11-28)

The same path, with the council's own data and words:

```
resident: "My recycling wasn't collected"
  -> turn: the councils pack's phrases ask for reportMissedBin, and the
     council bound it
  -> card: the resident's collections the council still takes a report of,
     read from the council's own system (listRecentCollections, signed for
     the resident), recorded as "offered" (nothing sent)
resident picks one and presses "Report missed bin"
  -> POST /v1/writes/<writeId>/confirm { accountId: <collectionId> }
  -> one signed POST to the council:
     { tool: "reportMissedBin", customer_id, collection_id, idempotency_key }
  <- { status: "done", reference } | { status: "refused", reason }
```

- **The council says until when (owner, 2026-11-28).** Its
  `listRecentCollections` answer is `{ collections: [{ collectionId, bins,
  collectionDate, reportableUntil }] }`, dates as YYYY-MM-DD. The card
  offers a collection from its day to its `reportableUntil`, never one
  still to come or past its last day; we never work the day out
  ourselves, because it changes with each bin, each council and each
  holiday week. The council checks again when the report arrives.
  Nothing reportable: the pack's `none` reply, no card.
- **Read from the council only.** `listRecentCollections` is the councils
  pack's data read (`dataReads`), and the write binds only with it: no
  sample data stands in for it. An answer that breaks its schema (a bin
  name that is not one plain line of up to 60 characters, a date not
  YYYY-MM-DD, an id with other characters) fails the turn closed.
- **The request names the collection by its own field.** Each write says
  how its request names the customer's choice (`writes/kinds.ts`,
  `optionField`): `account_id` for giving notice, `collection_id` here.
  The confirm routes and the public API still carry it as `accountId` /
  `account_id`; the card's `legend` ("Account", "Collection") is what the
  customer reads. A missed bin has no amount (an amount sent: 400).
- **Wording** (a draft for the owner) is the councils pack's, with the
  collection's `{bins}` and `{date}`: "Your missed food waste collection
  from 24 November 2026 has been reported. Reference MB-…". A question
  about it ("How do I report a missed bin?", "My bin wasn't emptied this
  week, how do I report it?") is not a request and goes to the FAQ, as
  before.
- **Brookfield** binds both in `clients/brookfield/tools.json`
  (`"undoable": false`: the card says a report can't be withdrawn here).
  `pnpm records:brookfield` serves the fictional council
  (`dev/council-platform.ts`): each resident's last two collection days
  from their bin-day round, and a report taken until the next working
  day, as Brookfield's FAQ says.
- **Tested.** `writes/missed-bin.test.ts` runs the real chat and confirm
  routes against the fictional council on loopback: only reportable
  collections on the card, one signed report naming `collection_id` for
  two presses at once, the council's refusal as sent, a lost answer then
  a retry with the same key, a collection not offered and an amount
  (400, nothing sent), nothing reportable (no card), and questions that
  stay with the FAQ. `writes/service.test.ts` checks the phrases both
  ways and a council answer that cannot be trusted;
  `tests/playwright/write-card.spec.ts` the card with two collections.

Open after giving notice and a missed bin:

- Owner: the card and result wording (a draft), and each real bank's
  terms for notice on part of a balance (the fictional ones are ours).
- Each real council's `listRecentCollections` and report endpoint, and
  what its answer may add (a new collection day, say), which the card
  does not show yet.
- The choice's id travels as `accountId` / `account_id` on the confirm
  routes for every write; a neutral name (`optionId`) would be a breaking
  change to the public API, so it waits for a v2 or a decision before
  anyone integrates.
