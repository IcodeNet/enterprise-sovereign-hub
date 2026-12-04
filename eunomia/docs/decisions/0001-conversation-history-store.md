# 0001 Where conversation history is stored

Status: **revised and decided 2026-11-04: Postgres** (see "Decision" at the end). First proposed the same day (roadmap 11a). The owner's asks behind it: history
the server owns (item 11), long-horizon goals kept across a conversation, and
"Langfuse runs on ClickHouse for performance; can we use it?".

## What history must do

- Append one turn and read one conversation, in order, many times a minute.
- Per tenant (each client its own instance) and per customer: a customer only
  ever reads their own conversations.
- Delete everything for one customer on request (data protection), and expire
  old conversations by a retention rule.
- Survive the cloud demo scaling to zero: the plan runs the API on Azure
  Container Apps with `minReplicas: 0`, so the container's own disk is lost
  whenever it stops. **This already affects every file-backed store today**
  (traces, approvals, challenges, outbox, feedback, spend ledger): they work
  locally and in tests, and would lose data in the cloud demo.
- Fit the demo budget (£7-10 a month in total, plan "Cloud demo").

## Options, with prices checked 2026-11-04

UK South retail prices from Azure's public Retail Prices API
(`prices.azure.com`, GBP):

| Option | Fit for history | Demo cost |
|---|---|---|
| Local JSON files (today) | Fine for one process in development; lost on scale-to-zero; no concurrent writers across replicas | £0 |
| SQLite | Good single-node engine; in the cloud it needs Azure Files for persistence, and SQLite's own documentation warns against network file systems (locking) | Azure Files cost |
| **Azure Table Storage** | Partition key = conversation id, row key = turn number: append and read one conversation are its cheapest operations; delete by partition; no built-in expiry (a daily clean-up job); entity up to 1 MB, a string property up to 64 KB | **£0.0347 per GB-month, £0.0003 per 10,000 reads or writes: pennies**; already planned for the spend counters |
| Cosmos DB serverless | Partition by conversation; built-in per-item expiry (TTL) for retention; JSON documents | £0.2233 per million request units; a free tier exists (a £0 meter is listed; its allowance not checked here) |
| PostgreSQL Flexible B1ms | The right relational home at client scale (roadmap 20 already plans Postgres); transactions, joins, row-level security for tenants | £0.0143 an hour, about **£10.44 a month for compute alone**: over the demo budget by itself |
| ClickHouse | Built for scanning huge append-only data (why Langfuse uses it for traces and scores); updates and deletes are heavy background mutations, and reading one conversation by key is not its strength | Self-hosting is outside the budget (plan) |

## On ClickHouse, specifically

Langfuse itself splits by workload: Postgres for the records it reads and
changes one at a time (projects, users, keys, prompts), ClickHouse for
append-only events it scans in bulk (traces, observations, scores).
Conversation history is the first kind: read one conversation, append one
turn, delete one customer. Analytics over many conversations is the second
kind, and Eunomia already has it: every turn is in Langfuse, which runs on
ClickHouse. So the lesson to take from Langfuse is the split, not the engine:
history in a store made for keyed reads and deletes; analytics in the trace
store.

## Proposal

1. One `ConversationStore` port (append a turn, read a conversation, delete a
   customer, expire before a date), with adapters chosen by configuration,
   like the other stores.
2. Adapters, in order: a file adapter for development and tests (built with
   item 11); Azure Table Storage for the cloud demo (pennies, and the same
   service as the planned counters); Postgres when a client's scale or
   reporting needs it (roadmap 20).
3. The same move for the other file-backed stores before the cloud demo
   (roadmap 0b): they lose data on scale-to-zero today.

## Open for the owner

- The Table Storage adapter's client: the official `@azure/data-tables`
  package (a new dependency, needs approval) or plain `fetch` against the REST
  API (no dependency, more code to sign requests). Raised 2026-11-03, still open.
- Retention: how long a conversation is kept (a compliance decision,
  roadmap 19).

## Decision (2026-11-04, revised)

The owner asked for something cheaper or free (Cosmos had been described as
expensive) and asked me to choose against the criteria: industrial strength,
near-zero cost, records an audit can rely on, deletion on request, UK
customers. Checked the same day:

| Option | Finding |
|---|---|
| SQLite | Free and a good local engine, but the container's disk is lost on scale-to-zero; on Azure Files, SQLite's own documentation warns of locking problems |
| SQLite + Litestream | Copies to Blob storage; one replica only |
| Redis (Upstash free: 256 MB, 500K commands a month, one database) | A cache, not a record store an audit relies on; kept for a shared rate limit or the response cache (decision 0002) when there are several replicas |
| Supabase free Postgres (500 MB) | Free projects pause after a week idle and need a manual restore |
| Cosmos DB free tier (1,000 RU/s, 25 GB, lifetime, provisioned only) | Free if throughput is capped; no hard stop on storage |
| **Neon free Postgres** | Compute sleeps after 5 idle minutes; storage 0.5-1 GB per project (Neon's pages disagree); over a limit it pauses rather than bills; **London region aws-eu-west-2** (generally available since February 2025) keeps UK data in the UK |
| ClickHouse | Not for keyed records (see above) |

**Chosen: Postgres**, the industry's usual home for audited records
(transactions, row-level security per tenant), and what roadmap 20 already
planned at client scale, so the demo and a pilot run the same code.
Development: Docker (`pnpm db:up`, its own compose project, port 5433,
separate from the Postgres inside Langfuse). Cloud demo: Neon free tier in
aws-eu-west-2. Client: `pg` (approved by the owner 2026-11-04; adds no audit
advisory). Before a real client: a data-processing agreement with the
hosting vendor. First user: customer goals (`apps/api/src/goals`); the file
stores move behind the same database next.

