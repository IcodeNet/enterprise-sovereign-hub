# Public API

Owner, 2026-11-08: a new public API, versioned on its own, over the existing
turn pipeline; not a rewrite. The pipeline holds the guards and verifiers the
suites cover, so a platform's traffic goes through the same steps as web chat.

**Who is who.** The _platform_ is the business buying the agent (a savings
platform, a council). Its _server_ calls this API with a _platform key_. Its
_customer_ (a saver, a resident) never calls it directly. The _installation_
is the instance serving that platform; each platform has its own.

Shipped so far: see "Status" at the end. Everything else here is design.

## The shape

Base path `/public/v1`. The platform owns its data and tools; the agent asks
for them. The platform names its conversations and messages with its own ids,
so a retry is safe and nothing has to be mapped on its side.

| Route | Key scope | Purpose |
| --- | --- | --- |
| `POST /public/v1/conversations` | runtime | Start: `id`, `customer_id`, `channel`, optional `metadata` |
| `GET /public/v1/conversations/{id}` | runtime | Status and turns |
| `POST /public/v1/conversations/{id}/messages` | runtime | A customer's message: `id`, `body`; the reply comes back in the response |
| `PUT /public/v1/conversations/{id}/assignee` | runtime | Pass to a person, or back to the agent |
| `PUT /public/v1/conversations/{id}/finish` | runtime | End it |
| `POST /public/v1/writes/{id}/confirm` | runtime | The customer pressed Confirm on a write's card: `customer_id`, `account_id`, optional `amount_minor_units` |
| `GET /public/v1/writes/{id}?customer_id=` | runtime | A write's state |

The routes exist only where the database does: without one there is no public
API (404), because keys and receipts must survive a restart. Turns use the
reply built from the evidence, as the inbound channel does; a live composer is
not available here yet.

The reply's body has the shape a later `agent.message` webhook will carry, so
adding webhooks changes nothing for a client already integrated. Direct
replies come first (owner, 2026-11-08): a first client then needs no webhook
receiver, and the turn deadline (20 s) is enough for FAQ answers. Long-running
work, such as back-office tasks, will need webhooks.

## Platform keys

`Authorization: Bearer <platform key>`. The secret is long, random and shown
once; only its SHA-256 hash is stored (a slow password hash adds nothing to a
secret that cannot be guessed). A key has a name, a scope (`runtime` or
`config`), an expiry, and can be revoked or rotated (a rotation keeps the old
key working for an overlap, 24 hours by default). It belongs to the
instance it was made on: no installation column, because each client has its
own instance.

### Partner isolation

A key also belongs to one _partner_: the organisation whose server holds it.
Create it with `platform-key create --name=<who> --partner=<partner id>`; a
rotation keeps the partner. Every conversation is recorded under the partner of
the key that started it, and every read or change by conversation id
(`GET /conversations/:id`, `PUT .../assignee`, `PUT .../finish`,
`POST .../messages`) is limited to that partner's conversations. Another
partner's conversation answers `404 not_found`, the same as an id nobody used,
so a key cannot tell that someone else's conversation exists. Keys of the same
partner share its conversations (a rotation's old and new key, or a test key
beside a live one). Starting a conversation under an id another partner already
uses is refused with `409`, which does reveal that the id is taken but nothing
else about it.

Keys and conversations made before partners existed all belong to the partner
`legacy`, the one partner those installations served. They keep working as
before, and keys made for any other partner cannot reach them. The database
migration (`alter table ... add column if not exists partner_id ... default
'legacy'`) does this on start-up, so nothing needs backfilling.

**Limits until two follow-up issues are done. Serve one partner per
installation until then.**

- Issue #49 (customer ids are one namespace shared by all partners): partner B
  can start its own conversation naming partner A's `customer_id` and send
  messages, and the turn runs as A's customer (A's goal, records and rate
  limit). Conversation ids are isolated; customer ids are not.
- Issue #47, "Scope partner write requests to the partner's key": a write
  (`/writes/:id`) is found by its id and the `customer_id` the partner names, not
  by partner. Its id is a random UUID, but a partner naming another partner's
  customer id and write id would reach it.

**Moving existing data off `legacy`.** When the first real partner is named, run
once `pnpm --filter @eunomia/api platform-key move-legacy --partner=<partner id>`.
It gives every key and conversation made before partners existed to that partner
in one transaction. **Stop every API server first.** Each API server keeps one
database connection open for as long as it runs and holds a lock on it (a
PostgreSQL advisory lock, number 4242008, shared by all servers). The command
asks for that lock exclusively before it does anything else; if any server holds
it, even one that has served nothing for hours, it changes nothing, says "Stop
every Eunomia API server first" and exits with code 2. It does not see a server
running a version from before this check, because that one holds no lock: stop
those by hand. It then locks both tables, waiting at most 15 seconds per lock
(`EUNOMIA_MOVE_LEGACY_LOCK_TIMEOUT_MS` changes this: a whole number of milliseconds, 1 or more); if another program keeps
them busy it says so, changes nothing and exits with code 2. After the move it
checks that no `legacy` row is left and prints the counts. Start the servers
again afterwards. `EUNOMIA_MOVE_LEGACY_LOCK_TIMEOUT_MS` must be a whole number of milliseconds, 1 or more (anything else is refused with exit code 2; 0 would mean waiting for ever). The SQL it runs is
`update platform_keys set partner_id = '<id>' where partner_id = 'legacy'` and
the same for `public_conversations`. New keys are made with
`platform-key create --name=<who> --partner=<id>` (`--partner <id>` also works);
the id is trimmed, lower-cased, 1 to 64 letters, digits or hyphens. `legacy` is
refused unless `--join-legacy` is added, to make a key that joins the old data
on purpose.

**If a server loses its lock.** If the server's lock connection is cut (a network
fault, a database restart) or the database was unreachable at start-up, the
server keeps trying again (after 0.5 s, then twice as long each time, up to 30 s)
and logs each loss and regain. While it does not hold the lock, every
`/public/v1` request answers `503 unavailable` ("Try again shortly", retryable,
with `retry-after`) and `/ready` answers 503 with a `serverLock` reason. A
connection that a firewall or load balancer cut without telling anyone is found
by a check every 5 seconds that must be answered within 2 seconds (the lock
must still be held), so the server pauses within about 7 seconds of the cut, not
at once. A request already past the check when the lock drops finishes normally,
which is why you must still stop every server before `move-legacy`. A server that starts
while a move is running waits the same way and serves as soon as the move ends.
Connect the API servers and the key tool to PostgreSQL directly: a connection
pooler in transaction mode (PgBouncer, for example) breaks session locks.

**Upgrading.** Restart every API server together; do not do a rolling deploy.
A server still on the old version ignores the partner column and would let one
partner's key reach another's conversation until it is replaced.

The platform vouches for `customer_id`. That is the trade-off of this shape: a
leaked key can act as any of that platform's customers, which is why keys
expire, rotate and have their own request limit.

## Retries

Each message carries the platform's own `id`. A repeat gets the stored reply
and the header `idempotent-replayed: true`; the turn does not run twice. The
first attempt writes an "in progress" receipt, and the database's unique row
decides the winner if two arrive at once: the loser is told to retry shortly.
The same `id` with a different body is refused. A receipt left in progress by
a crash can be taken over after two minutes.

## Errors

Every non-2xx response has one shape:

```json
{
  "code": "unavailable",
  "message": "The turn could not be completed.",
  "details": {
    "trace_id": "…",
    "retryable": true,
    "customer_message": "Something went wrong on our side. Nothing has changed."
  }
}
```

`message` is for the platform's developer; `customer_message`, when present,
is safe to show the customer and comes from the error catalogue, so an
internal cause cannot leak. Codes: `not_found`, `unauthenticated`,
`permission_denied`, `invalid_argument`, `failed_precondition`,
`resource_exhausted`, `already_exists`, `unavailable`, `deadline_exceeded`,
`internal`.

**A refusal is not an error.** A blocked message or an out-of-area resident
is a 200 with the reply and an `outcome`. Non-2xx means the API could not do
the job, so a client's retry logic never resends a refused message.

## Versioning

New fields and new values do not change the version: clients ignore what they
do not know. Removing or renaming anything means `/public/v2`, with the old
version running for a stated period (a contract term, owner to set).

The specification is generated from the code's own schemas, and a test fails
if a route is missing from it.

**Client.** `packages/client` (`@eunomia/client`, workspace-only until a
licence is chosen) is a TypeScript client generated from the specification; a
test fails if a route has no client method. See `packages/client/README.md`.

## Writes: a change on the customer's account

Owner, 2026-11-27: a change the platform's own system makes (giving notice
on a notice account; for a council, reporting a missed bin) is
confirmed by the customer alone, on a card, never by a chat message
(docs/platform-tools.md, Writes). Through this API it goes like this:

```
platform server: POST /conversations/{id}/messages { body: "Give notice on my notice account" }
  <- 200 { body, intent: "write", write_request: { write_id, title, offer,
           legend, options: [{ account_id, account, line, part }], confirm_label,
           warning, expires } }
platform app shows the card; the customer presses its button
platform server: POST /writes/{write_id}/confirm { customer_id, account_id, amount_minor_units? }
  -> one signed request to the platform's own system, keyed by write_id
  <- 200 { write_id, status: "done" | "refused" | "unconfirmed" | "sending",
           message, can_confirm, ... }
```

- **Only the customer's press may be relayed.** The platform vouches for
  it, as it vouches for `customer_id`: a contract term. A message saying
  "yes" is a new message, and offers a new card or none, never a
  confirmation.
- **Show the card as sent.** The `legend` (the heading over the choices:
  "Account", or "Collection" for a missed bin), the options, their lines
  and the `warning` (set when the platform cannot undo the change) are the
  installation's wording. Each option's `account_id` is the id of the
  choice to send back: an account when giving notice, a collection for a
  missed bin (2026-11-28). `part`, when set, is the bank's limits for a part of the
  balance, in pence; the whole is always allowed. A card can be confirmed
  until `expires` (15 minutes); after it, 409 `failed_precondition`, and
  the customer asks again.
- **Relaying twice is safe.** `write_id` is the idempotency key the
  platform's system receives; a repeat, even at the same moment, sends
  nothing more and returns the write's state.
- **`message` is what to tell the customer.** `done` and `refused` are
  final. `unconfirmed` means no answer could be trusted, never "done":
  `can_confirm` is true for 24 hours and confirming again sends the same
  key, for the same account and amount only (409 otherwise). `sending`
  means another relay of the same press is waiting for its answer: read
  it with `GET /writes/{id}`.
- **Refused here, in the error shape:** another customer's write
  (404, as if missing), an account the card did not offer or an amount
  outside the bank's limits (400, with `details.part`), a malformed id or
  body (400). Maintenance pauses confirmations with messages (503).

## Handing over to a person

When the agent hands a conversation over (a complaint, someone in difficulty)
or the platform assigns it to a person, the conversation is `with_person` and
the agent stops answering; a further message is refused with
`failed_precondition`, so nothing is silently dropped. The platform's own
team and channel are the destination: the reply carries the hand-off and its
reference.

## Status

Build order, each with the test that proves it: `docs/public-api.md` is
updated as each lands.

| # | Piece | State |
| --- | --- | --- |
| 1 | One shared way to run a customer turn | Done: `routes/turn-runner.ts`; the inbound channel gained the out-of-area rule and the installation's own FAQ |
| 2 | Platform keys | Done: `src/platform/`; `pnpm --filter @eunomia/api platform-key create\|list\|rotate\|revoke\|move-legacy` |
| 3 | Conversations | Done: `routes/public-api.ts`, memory and Postgres stores |
| 4 | Messages and receipts | Done: exactly one of eight concurrent copies starts (real Postgres) |
| 5 | Passing to a person | Done: the platform's own team is the destination; the reply carries the hand-off |
| 6 | Per-key limits and erasure | Done: one configured limit per key (`EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE`, default 600); erasure covers both new tables |
| 7 | Web app no longer carries a token | Waiting on the owner: how a customer of the hosted web app signs in (a platform embedding the agent calls this API from its own server and does not need it) |
| 8 | Generated specification | Done: `docs/public-api.openapi.json`, `pnpm --filter @eunomia/api public-openapi` |
| 9 | Writes (giving notice; a council's missed bin) | Done 2026-11-27: the card in the message reply, `POST /writes/{id}/confirm`, `GET /writes/{id}`; `src/writes/public-writes.test.ts` against the fictional savings platform. 2026-11-28: the card's `legend`; a missed bin runs the same routes (`src/writes/missed-bin.test.ts`) |
| 10 | Client SDK (`@eunomia/client`, E12) | Done: `packages/client`; drift test against the specification, and `apps/api/src/public-client.e2e.test.ts` against the real API. Private until a licence is chosen |
