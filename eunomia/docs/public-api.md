# Public API

Owner, 2026-11-08: a new public API, versioned on its own, over the existing
turn pipeline; not a rewrite. The pipeline holds the guards and verifiers the
suites cover, so a platform's traffic goes through the same steps as web chat.

**Who is who.** The _platform_ is the business buying the agent (a savings
platform, a council). Its _server_ calls this API with a _platform key_. Its
_customer_ (a saver, a resident) never calls it directly. The _installation_
is the instance serving that platform; each platform has its own.

Shipped so far: see "Status" at the end. Everything else here is design.

**New here?** [`docs/partner-quick-start.md`](partner-quick-start.md) is a
short, tested, copy-paste guide from nothing to a first answered message on a
local Eunomia, with curl and with the client, and what to do about each common
error.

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

Every route above that takes a `customer_id`, or acts on a conversation (and so
on its customer), answers only for customers the key's partner has been allowed
to act for: see "Customers a partner may act for" below.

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

### Customers a partner may act for

A `customer_id` is the platform's own name for its customer, so two partners on
one installation could use the same ids. Without a check, partner B could start
a conversation naming partner A's customer, and every turn would run as A's
customer: A's customer's goal, records, rate limit, hand-offs and write cards
([issue #49](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/49), "partners share one customer namespace"). So **a partner may only name customers it has been explicitly
allowed to act for. Deny by default:** a new partner can act for nobody until
customers are granted to it.

```bash
pnpm --filter @eunomia/api platform-key grant-customer  --partner=<partner id> --customer=<customer id>
pnpm --filter @eunomia/api platform-key grant-customer  --partner=<partner id> --from-conversations
pnpm --filter @eunomia/api platform-key revoke-customer --partner=<partner id> --customer=<customer id>
pnpm --filter @eunomia/api platform-key list-customers  --partner=<partner id>
```

`--customer` is the id exactly as the partner's server sends it in
`customer_id`: used as given (never trimmed; case kept), 1 to 128 characters,
no NUL character, the same rule the API applies to `customer_id` (a NUL is
refused with `400 invalid_argument`; spaces at the ends are allowed and are
part of the id, so quote such an id in the shell). `--from-conversations`
instead of `--customer` grants every customer of the partner's own existing
conversations in one go (it also gives back any of those revoked earlier). All
three require `--partner`, and accept `legacy` for an installation that has
not named its partner yet. Every customer id the tool prints is in double
quotes (JSON-style: `" x "`, not `x`), so spaces at its ends show
([issue #61](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/61)).
Every character outside printable ASCII (space to `~`) is printed as a
`\uXXXX` escape (its Unicode number in hexadecimal;
[issue #67](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/67)),
so two ids that look alike on screen print differently: a non-breaking space
(U+00A0) shows as `\u00a0`, a zero-width space (U+200B) as `\u200b`, and a
right-to-left override (U+202E, which reverses how the text after it is
displayed) as `\u202e`. Accented letters are escaped too (`café` prints as
`"caf\u00e9"`), because the same letter can also be written as a plain letter
plus a combining accent (`"cafe\u0301"`), which looks identical but is a
different id. A character beyond U+FFFF, such as an emoji, prints as its two
UTF-16 halves (`\ud83d\ude00`), as JSON writes it, so every printed id is
still valid JSON and reads back to the exact id. To grant or revoke such an id,
pass the real characters in `--customer`, not the escapes.

`list-customers` prints plain text, one line per customer by the bytes of the
id, then a count:

```text
"customer-001"  granted 2026-12-13T10:00:00.000Z
"customer-002"  granted 2026-12-13T10:00:00.000Z  also granted to: partner-b
2 customer(s) for partner partner-a; 1 also granted to other partners.
```

A reviewer can also read every partner, its keys (name, scope, status and times; never the secret or its hash) and its granted customers, quoted the same way, in the developer view's read-only "Partners and keys" panel (`GET /v1/dev/partners`, reviewers only, only while developer tools are on; `docs/industrialisation/23-e09-admin-portal-inventory.md`, section 3, item 4). It changes nothing: keys and grants are still made and revoked with `platform-key`.

`also granted to:` names the other partners allowed the same customer. That is
allowed (see "Write cards belong to the partner that showed them" below), but
worth seeing when you review a partner's list.

A grant belongs to the partner, so every key of that partner (rotations
included) uses it. The grants are stored in the `partner_customers`
table (one row per partner and customer).

**The refusal.** A customer not granted to the key's partner answers
`404 not_found` with the same body whether that customer belongs to another
partner or to nobody, so the refusal reveals neither:

- `POST /conversations` naming such a customer: `404`, "No customer with that
  id." Nothing is stored, and the conversation id is not looked at.
- `GET /conversations/:id`, `PUT .../assignee`, `PUT .../finish`,
  `POST .../messages` on a conversation whose customer is no longer granted
  (the grant was revoked after it started): `404`, "No conversation with that
  id.", the same as an id never used. A revocation takes effect from the next
  request (a request already past the check finishes) and stops existing
  conversations too; granting again restores them.
- `GET /writes/:id` and `POST /writes/:id/confirm` naming such a customer:
  `404`, "No write with that id for that customer.", the same as a write that
  does not exist.

It is `404` rather than `403` because every "this is not yours" on this API is
already a `404` (another partner's conversation or write, another customer's write);
`403 permission_denied` here only ever means the key has the wrong scope.
Starting a conversation for a customer the partner _is_ allowed, under an id
another partner already uses, still answers `409 already_exists`.

**Upgrading.** (All upgrade steps in order: [`upgrading.md`](upgrading.md).) The table is made the first time a server (or the key tool)
starts with this version. Only then, every partner is allowed every customer
it already has a conversation with: `legacy`, and any partner already named
(by `move-legacy`, or by keys made with `--partner`). So a partner that was
working keeps working for those customers; a grant revoked later is not given
back on a restart. Customers that are new after the upgrade need
`grant-customer`, also on a `legacy` installation. `move-legacy` (below) hands
the `legacy` partner's grants to the partner it names.

**After upgrading, review each partner's customers.** Run
`pnpm --filter @eunomia/api platform-key list-customers --partner=<partner id>`
for every partner (and `legacy`), and `revoke-customer` any customer you did
not expect. Why: the one-time upgrade grants each partner every customer named
in its existing conversations, without asking whether the partner should have
had them. Before this version a partner could start a conversation naming any
customer id, another partner's included (the gap closed by
[issue #49](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/49)),
so a customer reached that way would be granted too, silently. A line marked
`also granted to:` is the first place to look.

**Write cards belong to the partner that showed them ([issue #47](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/47), "scope partner write requests to the
partner's key").** A write card (`write_request` in a message reply) records the
partner whose conversation showed it, and `GET /writes/:id` and
`POST /writes/:id/confirm` reach it only with a key of that partner (and its
`customer_id`). So one customer id may be granted to several partners: if
partners A and B both act for a customer, B cannot see or confirm a write made
through A's conversations, nor A one of B's, even knowing its id. A card shown
in the customer's own web chat has no partner and belongs to the web chat: **no
partner can see or confirm it on this API.** (The customer, signed in to web
chat, still reaches every write of their own there, whichever channel showed
it: they are the customer.) Each of these refusals is `404 not_found` with the
same body as a write id that does not exist.

What stays shared between partners granted the same customer is the
customer's own, by design, and never another partner's conversation or write:
the customer's records on the platform's system, their goal (set by the
customer, only read here), and the per-customer rate limit (it counts the
customer's turns on every channel together). So one partner can use up a
shared customer's rate limit for the other partner and for the customer's own
web chat, and a partner that gets `429` for a customer it has sent little for
can infer that the customer is busy on another channel; nothing more about
that traffic is revealed. A
request that needs a person's approval is kept per partner, so two partners
relaying the same request get one pending approval each.

**Upgrading (#47).** Stop every API server running an older version before
starting this one (no rolling deploy): an older server ignores the partner on
writes and records new cards with no partner, so the partner whose
conversation showed such a card would then get `404` for it. On the first
start of this version the write table
(`platform_writes`) gets a `partner_id` column, once. A write already there takes
the partner of the conversation whose turn showed its card, where that link
exists (the write's trace id names a turn of a partner conversation; on an
installation that has not named its partner that is `legacy`, and `move-legacy`
moves those writes with the conversations). Every other existing write, the
web chat's and any whose turn is no longer there, has no partner: the
customer can still use it in web chat, but no partner can see or confirm it,
including one that was shown on the partner API before the upgrade and whose
link was lost (a card lasts 15 minutes, so in practice only a past write's state
is affected). Without a database, writes are kept in a file (`writes.json`):
those from before this version have no partner and are likewise invisible to
partners.

**Moving existing data off `legacy`.** When the first real partner is named, run
once `pnpm --filter @eunomia/api platform-key move-legacy --partner=<partner id>`.
It gives every key and conversation made before partners existed to that partner
in one transaction, and with them the customers the `legacy` partner is
granted, so the partner keeps the customers it was serving. Those are the
grants alone: since the upgrade the grants started with every customer of the
legacy conversations, and one revoked since stays revoked (granting from the
conversations again would bring it back). **Stop every API server first.** Each API server keeps one
database connection open for as long as it runs and holds a lock on it (a
PostgreSQL advisory lock, number 4242008, shared by all servers). The command
asks for that lock exclusively before it does anything else; if any server holds
it, even one that has served nothing for hours, it changes nothing, says "Stop
every Eunomia API server first" and exits with code 2. It does not see a server
running a version from before this check, because that one holds no lock: stop
those by hand. It then locks the four tables (keys, conversations, customer grants and writes), waiting at most 15 seconds per lock
(`EUNOMIA_MOVE_LEGACY_LOCK_TIMEOUT_MS` changes this: a whole number of milliseconds, 1 or more); if another program keeps
them busy it says so, changes nothing and exits with code 2. After the move it
checks that no `legacy` row is left in any of them and prints the counts (keys,
conversations, their writes, customers granted). Start the servers
again afterwards. `EUNOMIA_MOVE_LEGACY_LOCK_TIMEOUT_MS` must be a whole number of milliseconds, 1 or more (anything else is refused with exit code 2; 0 would mean waiting for ever). The SQL it runs is
`update platform_keys set partner_id = '<id>' where partner_id = 'legacy'` and
the same for `public_conversations` and `platform_writes`, after `insert into partner_customers` of
every legacy grant for the new partner and `delete` of the legacy grants. New keys are made with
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

The platform vouches for `customer_id`, within the customers granted to its
partner. That is the trade-off of this shape: a leaked key can act as any
customer granted to that partner, which is why keys expire, rotate and have
their own request limit.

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

**The trace id.** Every error reply has `details.trace_id`, the id to quote to
support: they use it to find the request in the server's logs. A failed turn
carries the turn's own trace id. Every other error reply (`400`, `401`, `403`,
`404`, `409`, the key's own `429` "too many requests", `500`, `503`) carries one
too, since issue
[#185](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/185): a
random id made for that one request and written only to the server's log, with
the status and the reason. It names no key, partner, customer or conversation,
so it tells a caller, even one without a valid platform key, nothing new; a
`404` for another partner's conversation and one for an id never used still
look the same.

**How long to wait (`Retry-After`).** When the API knows how long to wait
before a retry, the error reply also has a `Retry-After` header, in whole
seconds:

| Reply | When | `Retry-After` |
| --- | --- | --- |
| `409 already_exists`, "That message is being answered." | The same message id is still being answered | 1 |
| `429 resource_exhausted` | A key or a customer is over its request limit | Seconds until the oldest counted request leaves the limit's window |
| `503 unavailable`, "Keys cannot be checked right now." | The key store or the key's limit store cannot be reached | 5 |
| `503 unavailable`, "Try again shortly." | The server does not hold its lock (see "If a server loses its lock") | 5 |
| `503 unavailable`, "The turn could not be recorded." | The turn's record could not be saved | 5 |

Other failures (a 503 from the error catalogue, for example) may come without
it; then use your own backoff. The client in `packages/client` gives the value
as `retryAfterSeconds` on its error.

**A refusal is not an error.** A blocked message or an out-of-area resident
is a 200 with the reply and an `outcome`. Non-2xx means the API could not do
the job, so a client's retry logic never resends a refused message.

## Versioning

New fields and new values do not change the version: clients ignore what they
do not know. Removing or renaming anything means `/public/v2`, with the old
version running for a stated period (a contract term, owner to set).

> **A proposal to change this rule is waiting for the owner.**
> [`docs/versioning.md`, section 2](versioning.md#2-the-partner-apis-version-follows-the-frozen-v1-baseline)
> proposes that an addition raises the middle (MINOR) part of the
> specification's own version number, `info.version` (today `1.0.0`), while the
> path stays `/public/v1`. Until the owner approves that proposal, the rule above
> stands: an addition changes no version number. The version rule, a new major
> version (`/public/v2`) and the support period for an old version are owner
> decisions
> ([doc 22](industrialisation/22-e12-packaging-inventory.md#4-next-small-prs),
> item 6 for the version rule, item 15 for a new major version and its
> support period).

The specification is generated from the code's own schemas, and a test fails
if a route is missing from it. The reference page for partner developers,
[`public-api-reference.md`](public-api-reference.md) (each route, its fields
explained, an example and the error catalogue), is generated from the same code
(`pnpm --filter @eunomia/api public-api-reference`); a test and "Eunomia
checks" fail when it is out of date.

**Compatibility with v1.** `pnpm api:compat` (in `eunomia/`, and a step of
"Eunomia checks" on every pull request) compares the generated specification
with the frozen v1 specification,
[`docs/api-baselines/public-api.v1.openapi.json`](api-baselines/public-api.v1.openapi.json),
and fails on a change that could break a partner's working code: a removed
path or method, a removed or renamed response field, a new required request
field or parameter, a narrowed type or allowed value, a removed status code,
or a stricter sign-in (a looser one passes with a note for the reviewer).
Additions pass. When it fails, make the change additive or ask the owner for
`/public/v2`; the baseline is replaced only for a deliberate new major version,
an owner decision ([`docs/api-baselines/README.md`](api-baselines/README.md)).

**Client.** `packages/client` (`@eunomia/client`, workspace-only; proprietary,
see [`LICENSE`](../LICENSE); publishing it is a separate owner decision, doc 22
item 13) is a TypeScript client generated from the specification; a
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
- **Refused here, in the error shape:** another customer's write, a write
  shown in another partner's conversation or in the customer's own web chat
  (issue #47), or a customer not granted to the key's partner (404, as if
  missing), an account the card did not offer or an amount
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
| 2 | Platform keys | Done: `src/platform/`; `pnpm --filter @eunomia/api platform-key create\|list\|rotate\|revoke\|move-legacy\|grant-customer\|revoke-customer\|list-customers`; 2026-12-13: a partner acts only for customers granted to it (issue #49) |
| 3 | Conversations | Done: `routes/public-api.ts`, memory and Postgres stores |
| 4 | Messages and receipts | Done: exactly one of eight concurrent copies starts (real Postgres) |
| 5 | Passing to a person | Done: the platform's own team is the destination; the reply carries the hand-off |
| 6 | Per-key limits and erasure | Done: one configured limit per key (`EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE`, default 600); erasure covers both new tables, and the partners' customer grants |
| 7 | Web app no longer carries a token | Waiting on the owner: how a customer of the hosted web app signs in (a platform embedding the agent calls this API from its own server and does not need it) |
| 8 | Generated specification | Done: `docs/public-api.openapi.json`, `pnpm --filter @eunomia/api public-openapi` |
| 9 | Writes (giving notice; a council's missed bin) | Done 2026-11-27: the card in the message reply, `POST /writes/{id}/confirm`, `GET /writes/{id}`; `src/writes/public-writes.test.ts` against the fictional savings platform. 2026-11-28: the card's `legend`; a missed bin runs the same routes (`src/writes/missed-bin.test.ts`) |
| 10 | Client SDK (`@eunomia/client`, E12) | Done: `packages/client`; drift test against the specification, and `apps/api/src/public-client.e2e.test.ts` against the real API. Private and proprietary (see `LICENSE`); publishing is a separate owner decision (doc 22 item 13) |
