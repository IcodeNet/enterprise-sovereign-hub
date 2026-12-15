# E11 inventory: how Eunomia copes with slowness, failure and load today

Date: 14 December 2026. Branch `e11/resilience-inventory`, based on `industrialisation/eunomia` at [`d5f99b4`](https://github.com/IcodeNet/enterprise-sovereign-hub/commit/d5f99b4c636f5de78f77f0796aac9f4a633fbf40) ("docs(eunomia): E10 rollback runbook (#111)").

This is the first step of E11, the workstream for operational resilience and performance ([issue #12](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/12), "Operational resilience and performance"). Its controls say "Audit existing code first", so this document only writes down what exists, measures what can be measured for free on one machine, and lists the gaps against the issue's acceptance criterion. **It changes no code and no CI.** No model was called, no cloud resource was touched, and the shared development database was not stopped or changed.

Words used below:

- **Resilience**: how well the service keeps answering, or fails in a safe and clear way, when something it depends on is slow or down.
- **Timeout** (or **time limit**): the longest the service waits for something before giving up on it. **Deadline**: one time limit for a whole piece of work (a chat turn), shared by every step inside it, so slow steps cannot add up past it.
- **Retry**: sending the same request again after a failure that might not happen twice (a dropped connection, a busy server). **Backoff**: waiting a little longer before each retry. **Jitter**: making each wait a bit random, so many callers do not all retry at the same moment.
- **Idempotency**: a request that has the same effect whether it arrives once or twice. An **idempotency key** is a name the client gives one request and repeats on every retry of it, so the server can tell "the same request again" from "a new request" and run it only once.
- **Circuit breaker**: a switch in front of a dependency (a model provider, a platform's system). After a few failures in a row it "opens" and the service stops calling that dependency for a while, using a fallback instead, so a dead dependency does not slow every request. After the wait it lets one call through to see whether the dependency is back.
- **Ladder** (classifier ladder): the ordered list of ways to work out what a message is asking, tried cheapest first: the built-in rules, then a model, then the next model.
- **Rate limit**: the most requests one caller may make in a time window; past it the service answers 429 ("too many requests") with a `Retry-After` header saying how long to wait.
- **Spend guard** (denial-of-wallet guard): the rules that stop anyone, by accident or on purpose, running up the bill for paid models.
- **Liveness** and **readiness**: two questions a hosting platform asks a running server. Liveness (`/health`): is the process up? Readiness (`/ready`): can it serve requests safely right now? A platform sends no traffic to a server that is not ready, and restarts one that is not live.
- **Connection pool**: a small set of database connections kept open and shared by all requests, because opening a connection for every request is slow.
- **Back-pressure**: a way for a busy part of the system to slow down whoever is sending it work (by refusing, queueing with a limit, or pausing), instead of accepting everything and running out of memory or time.
- **Latency**: how long one request takes, from sending it to getting the whole answer. **Throughput**: how many requests are completed per second.
- **Percentiles (p50, p95, p99)**: sort every request's latency from fastest to slowest. p50 (the median) is the time half the requests beat; **p95** is the time 95 in every 100 requests beat, so only the slowest 5 in 100 took longer; p99 leaves out only the slowest 1 in 100. A p95 says more about what users feel than an average, because an average hides the slow tail.
- **Error rate**: the share of requests that failed. **Recovery time**: how long after a dependency comes back the service is ready again. **Capacity**: the most load the service handles while still meeting its targets.
- **SLO** (service level objective): a target the owner agrees for one of those numbers, for example "p95 under 2 seconds for 99.5% of a month". The issue's acceptance criterion measures against approved SLOs; **none exist yet** (section 3).
- **Load test**: sending many requests, often in parallel, to measure latency, error rate and throughput as the load grows. **Concurrency** (in a load test): how many requests are in flight at once.
- **Trace**: the per-turn record of what happened, kept by the API and, when configured, sent to [Langfuse](https://langfuse.com), the tracing tool the project uses.

## 1. What exists today

All paths are under `eunomia/`. Times are written in seconds in the text; the code names each one, and that name is given.

### 1.1 Timeouts and deadlines

| What | Limit | Where | Notes |
|------|-------|-------|-------|
| **Whole chat turn** | 20 s (`DEFAULT_TURN_DEADLINE_MS`) | `startTurnDeadline` in [`routes/chat-turn.ts`](../../apps/api/src/routes/chat-turn.ts), started by `runTurn` in [`routes/turn-runner.ts`](../../apps/api/src/routes/turn-runner.ts) | One deadline per turn. Its signal goes to every step and every network call, so retries and slow dependencies cannot add up past it; when it passes the turn fails as `turn_deadline` with a fixed reply. "Draft deadline" in the code: chosen in the design review (owner decision 4), never measured against real traffic. |
| **One tool call** | 8 s (`TOOL_TIME_LIMIT_MS`) | [`packages/tools/src/kit.ts`](../../packages/tools/src/kit.ts) | Above the platform request limit below, so a slow platform fails with that request's own "timeout" first. A failed read is retried once after 150 ms (`TOOL_RETRY_BACKOFF_MS`, `chat-turn.ts`); two tries still fit inside the turn deadline. A `ToolTimeoutError` ends the turn as `tool_unavailable`. Added by E06 ([17-e06-gateway-inventory.md](17-e06-gateway-inventory.md)). |
| **One signed request to a platform's system** | 2 s to connect, 5 s in all, 256 KB at most (`DEFAULT_LIMITS`) | [`platform/outbound.ts`](../../apps/api/src/platform/outbound.ts) | No redirects, JSON only, only the hosts the platform registered. |
| **Composing a reply with an online model** | 12 s (`COMPOSE_TIMEOUT_MS`); 18 s for a local Ollama model (`OLLAMA_COMPOSE_TIMEOUT_MS`) | [`agent/online-composer.ts`](../../apps/api/src/agent/online-composer.ts) | Combined with the turn deadline: whichever comes first. On failure the offline reply is served (section 1.12). |
| **Intent classifier with a model** | 4 s per attempt (`DEFAULT_CLASSIFIER_TIMEOUT_MS`), at most 1 retry; a provider's `Retry-After` longer than 2 s (`MAX_CLASSIFIER_RETRY_AFTER_MS`) is not waited out | [`agent/intent-classifier.ts`](../../apps/api/src/agent/intent-classifier.ts) | **Owner-review file** (doc 13); described only. Each setting can be changed by an `EUNOMIA_CLASSIFIER_*` variable and is held between a fixed lowest and highest value. |
| **Database** | 3 s to get or open a connection, 5 s per statement (PostgreSQL stops it), 6 s for the client to stop waiting (`POSTGRES_TIME_LIMITS`) | [`server.ts`](../../apps/api/src/server.ts) | Applies to every store on the shared pool (section 1.8). |
| **Langfuse send** | 5 s per attempt (`LANGFUSE_ATTEMPT_TIMEOUT_MS`) | [`trace/langfuse-sink.ts`](../../apps/api/src/trace/langfuse-sink.ts) | After the reply is sent, so it never slows a turn. |
| **Readiness probes of optional services** | 2 s (`PROBE_TIMEOUT_MS`) | [`shared/dependency-probes.ts`](../../apps/api/src/shared/dependency-probes.ts) | Section 1.6. |
| **Web app to API** | chat 25 s (`DEFAULT_UPSTREAM_TIMEOUT_MS` in [`apps/web/app/api/chat/route.ts`](../../apps/web/app/api/chat/route.ts), settable up to 60 s); other routes 10 s ([`apps/web/app/api/_lib/forward.ts`](../../apps/web/app/api/_lib/forward.ts)) | web app | The chat limit sits above the API's 20-second turn deadline, so the API's own fixed reply arrives first. |
| **Graceful stop** | 25 s (`GRACEFUL_STOP_LIMIT_MS` = turn deadline + 5 s for the close steps), below the platform's 30 s (`PLATFORM_STOP_GRACE_MS`) | [`shared/graceful-stop.ts`](../../apps/api/src/shared/graceful-stop.ts) | Section 1.5. |

The Fastify server itself sets no request, connection or keep-alive timeout of its own (`Fastify({ logger })` in `server.ts`), so it relies on Node's defaults and the limits above.

**The classifier's circuit breaker and ladder** (owner-review files `agent/intent-classifier.ts` and `agent/intent-router.ts`, [doc 13](13-e01-extraction-plan.md#areas-that-need-an-owner-review-first); described, not changed). The rules are always tried first and cost nothing. If they are unsure, and models are allowed for the turn, each model on the ladder is tried in order; a failure moves to the next rung, and if every rung fails the rule result is used with a `degradationReason`. The classifier has its **own** breaker, a single one for the whole process (not one per model): after 3 failures in a row (`DEFAULT_CLASSIFIER_CIRCUIT_BREAKER_FAILURE_THRESHOLD`) it opens for 30 s (`DEFAULT_CLASSIFIER_CIRCUIT_BREAKER_RESET_MS`) and every turn uses the rules alone, traced as `circuit_open`. Local Ollama models stay off the ladder unless listed, because a slow local rung would add seconds to every unclear message.

### 1.2 Retries and idempotency keys

- **One retry rule for calls to other services**: `withRetry` in [`shared/retry.ts`](../../apps/api/src/shared/retry.ts). Only what trying again can help is retried (a timeout, a dropped connection, HTTP 408, 425, 429 or any 5xx); a 400, 401, 403 or 404 fails at once. Default 3 sends in all, waits starting at up to 0.2 s and doubling to at most 5 s, with full jitter; a service's `Retry-After` is honoured, but one longer than the caller allows is not waited out (the call fails and the caller's fallback takes over). The turn deadline cuts every wait short. Used by the Langfuse sink and the review queues.
- **Tool reads**: one retry after 150 ms (section 1.1). A tool whose answer broke its schema is not retried (it would break the same way).
- **Model compose**: not retried inside a turn; a failure serves the offline reply and feeds the breaker (section 1.12).
- **Chat turns: `Idempotency-Key`** ([`shared/idempotent-replies.ts`](../../apps/api/src/shared/idempotent-replies.ts), wired in [`routes/chat.ts`](../../apps/api/src/routes/chat.ts)). A client that names a turn with this header and sends it again gets the first reply back, marked `idempotent-replayed: true`, without the turn running twice (no second conversation entry, no second paid-turn reservation, no second handoff). A repeat while the first is still running waits for it; a "try again" reply (408, 425, 429, 5xx) is not kept, so the retry really runs; the same key with a different message is refused with 422. Kept for 10 minutes, at most 10,000 keys, **in this process's memory only**: with two API copies a retry that lands on the other copy runs again. The web app passes the header through ([`apps/web/app/api/_lib/forward.ts`](../../apps/web/app/api/_lib/forward.ts)).
- **Public API messages**: receipts kept in the database; a receipt still "in progress" after 2 minutes (`RECEIPT_TAKEOVER_MS` in [`routes/public-api.ts`](../../apps/api/src/routes/public-api.ts)) is taken as left by a crash and may be taken over.
- **Platform writes** (giving notice): each write is sent with its own key, and may be sent again with that key for 24 hours (`RETRY_WINDOW_MS` in [`writes/service.ts`](../../apps/api/src/writes/service.ts)); the platform must keep keys at least that long ([`docs/platform-tools.md`](../platform-tools.md)). A write still "sending" after 30 s (`STALE_SENDING_MS`) reads as unconfirmed.
- **Signed inbound messages** (Telegram, email gateway): a replay check in [`routes/inbound.ts`](../../apps/api/src/routes/inbound.ts) refuses a message seen before, in memory.
- **Review queue outbox** ([`review/review-outbox.ts`](../../apps/api/src/review/review-outbox.ts)): a request to a Langfuse review queue is written down first and removed only when Langfuse accepts it; failed sends wait 30 s, then double, up to an hour, and are set aside after 50 tries (about two days).

### 1.3 Rate limits, spend guard and invites

- **Per customer** (chat and signed inbound channels share it): 30 turns a minute by default (`EUNOMIA_RATE_LIMIT_PER_MINUTE`), a sliding window in [`shared/rate-limit.ts`](../../apps/api/src/shared/rate-limit.ts). Over it: 429, `Retry-After` in seconds, the catalogue reply "You're sending messages quickly", checked before any work is done.
- **Per platform key** (public API): 600 calls a minute by default (`DEFAULT_PUBLIC_KEY_LIMIT_PER_MINUTE`, `EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE`), same limiter class, in [`platform/authenticate.ts`](../../apps/api/src/platform/authenticate.ts).
- Both live **in this process's memory**: each API copy counts on its own, and a restart forgets. A shared store is a roadmap item (item 20, "Scale-out", [`docs/roadmap.md`](../roadmap.md)).
- **Spend guard** ([`spend/spend-guard.ts`](../../apps/api/src/spend/spend-guard.ts), [`spend/spend-config.ts`](../../apps/api/src/spend/spend-config.ts)): each access code has a daily allowance of paid-model turns, reserved before the turn runs so a burst of parallel requests cannot overshoot it; the month has a spend ceiling (default £3, `EUNOMIA_MONTHLY_CEILING_GBP`), counted from real token use after each turn; a model with no known price is refused. Every refusal fails closed to the offline reply, never an error. Local Ollama models are never gated. The counts are kept in PostgreSQL ([`spend/postgres-spend-ledger.ts`](../../apps/api/src/spend/postgres-spend-ledger.ts)) when a database is set, so they are shared by every copy.
- **Invites**: the invites file (`EUNOMIA_INVITES_PATH`) lists who may use paid models; it is re-read on each check, so revoking a code takes effect at once. In production nobody is invited unless the file is named.

### 1.4 Body and input limits

Chat messages are at most 2,000 characters, with at most 6 earlier messages of history (`ChatRequest` in `routes/chat.ts`); public API bodies at most 32 KB (`BODY_LIMIT_BYTES` in `routes/public-api.ts`); the web app forwards at most 8 KB (32 KB for developer routes). These cap the work one request can ask for.

### 1.5 Graceful stop ([PR #105](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/105) and [PR #106](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/106))

On the first `SIGTERM` or `SIGINT` (the "please stop" signals a platform or Ctrl+C sends), `stopGracefullyOnSignals` in [`shared/graceful-stop.ts`](../../apps/api/src/shared/graceful-stop.ts) closes the server once: new requests are refused, running requests finish, replies carry `Connection: close`, open live-event streams are ended, then the close steps run (last trace spans sent, review outbox timer stopped, server lock released, database pool ended), and the process exits 0. A close that fails or takes longer than 25 s exits 1; a second signal exits at once. Details and tests in [18-e10-deployment-inventory.md](18-e10-deployment-inventory.md), section 4, item 6.

### 1.6 Health and readiness

`GET /health` answers while the process runs. `GET /ready` ([`shared/readiness.ts`](../../apps/api/src/shared/readiness.ts), `server.ts`) answers 503 unless the policy audit, approval and trace stores can be read and the account data answers, and (with a database) unless this server holds its server lock (section 1.7). Each database store check is reused for 30 s when it passed and 5 s when it failed (`DATABASE_STORE_CHECK_CACHE_MS`, `DATABASE_STORE_FAILURE_CACHE_MS`), so frequent polls never pile onto a slow database. A passing answer is dropped early when the database pool reports a lost connection: the next poll then reads the database again, at most once a second per store (`DATABASE_STORE_ERROR_RECHECK_MS`, section 4, item 7). The gap that remains: a cached answer opens no connection, so once nothing has used the database for 10 s the pool holds no connections (it closes one left unused that long, the `pg` library's default idle limit), even with `/ready` polled every second. With no connection to lose there is no pool error, and the store checks notice only when their cached "ok" runs out, up to 30 s after their last real check; the server lock (about 7 s at worst) is then the only quick signal. Optional services (Langfuse, OpenAI, Ollama, the review queue, the goal store, quality alerts) are probed with a 2-second limit, cached for 30 s, and can show "degraded" but never fail readiness, because a turn is still answered without them. The public answer is generic; the real error goes to the log.

### 1.7 The server lock and its heartbeat

[`shared/postgres-api-presence.ts`](../../apps/api/src/shared/postgres-api-presence.ts). Each API server holds one dedicated database connection (not from the pool) with a shared advisory lock on it (a lock by agreed number, `API_PRESENCE_LOCK`), so `platform-key move-legacy` can tell for certain that no server is running. Every 5 s (`PRESENCE_HEARTBEAT_MS`) it checks it still holds the lock, and treats no answer within 2 s (`PRESENCE_HEARTBEAT_TIMEOUT_MS`) as a lost lock, because a firewall can cut an idle connection silently. After a loss it tries again, first after 0.5 s, doubling up to 30 s (`PRESENCE_RETRY_FIRST_MS`, `PRESENCE_RETRY_MAX_MS`), so a database that is down is not hammered. While the lock is lost, `/ready` fails and the public API answers 503 with `Retry-After: 5`. Opening the lock connection may take at most 3 s; stopping waits at most 1 s for it to close politely.

### 1.8 Database pool and migrations

- **Pool**: one `pg.Pool` for the API, **5 connections at most** (`max: 5` in `server.ts`), with the time limits of section 1.1. The command-line scripts use one connection each. The size is fixed in code, not a setting, and was never measured against load (section 2.3 suggests it is not yet the limit). **A lost connection never stops the server** (since 15 December 2026): `watchPoolErrors` ([`shared/pg-pool-errors.ts`](../../apps/api/src/shared/pg-pool-errors.ts)) logs the loss of an idle connection (the pool's own `error` event) and also of a connection a store has checked out for a transaction (each connection's `error` event). Before, only idle connections had a listener, and the database fault script's "stop" fault crashed the API in 4 of 7 runs when a trace write's connection was lost mid-transaction. The server lock's own dedicated connection already had its listener (`shared/postgres-api-presence.ts`).
- **Migrations**: no migration tool; each store creates its own tables at start-up ("create table if not exists", "add column if not exists"), one transaction per store behind an advisory lock so two servers starting together do not collide ([`shared/postgres-migrate.ts`](../../apps/api/src/shared/postgres-migrate.ts)). Changes so far only add, so an older release can run on newer tables; the rule is written in the rollback runbook ([`docs/runbooks/rollback.md`](../runbooks/rollback.md)) but not enforced by a check. Full detail: [18-e10-deployment-inventory.md](18-e10-deployment-inventory.md), section 1.5.
- **Writes are serialised per process.** Most services (traces, policy audit, approvals, challenges, spend, conversations, handoffs, feedback) put their writes through a `SerialQueue` ([`shared/serial-queue.ts`](../../apps/api/src/shared/serial-queue.ts)): one at a time, in order. The policy audit chain also takes a database advisory lock per append, because each record is chained to the one before. This keeps records consistent, and is probably what bounds throughput in section 2.3 (not proven).

### 1.9 Caching

There is no response cache and no shared cache (no Redis or similar). What is kept in memory:

- readiness results and dependency probes (section 1.6);
- the platform tool bindings read from `tools.json`, loaded once ([`platform/tool-bindings.ts`](../../apps/api/src/platform/tool-bindings.ts));
- the FAQ corpus, loaded once; a failed load is not kept, so the next turn tries again ([`knowledge/corpus-faq.ts`](../../apps/api/src/knowledge/corpus-faq.ts));
- organisation sign-in signing keys, fetched and kept by the token checker ([`auth/oidc-identity-resolver.ts`](../../apps/api/src/auth/oidc-identity-resolver.ts));
- the review queue ids ([`review/review-queues.ts`](../../apps/api/src/review/review-queues.ts));
- idempotent replies and the inbound replay check (section 1.2);
- a platform key's "last used" time, written at most once a minute per key (`TOUCH_EVERY_MS`, `platform/authenticate.ts`).

### 1.10 The live-event stream

`GET /v1/realtime/stream` ([`routes/realtime.ts`](../../apps/api/src/routes/realtime.ts), [`realtime/event-bus.ts`](../../apps/api/src/realtime/event-bus.ts)) is a server-sent event stream (a long-lived HTTP answer the server keeps writing events into) for the developer view only; it does not exist when developer tools are off, as in production. A `ping` is written every 15 s to keep the connection open; streams are ended on graceful stop. **No limits**: no cap on open streams per customer or in all, no maximum stream age, and writes ignore back-pressure (`reply.raw.write` is not checked, so a slow reader's events pile up in memory). Events are per process, so a second API copy's events never reach a stream on the first.

### 1.11 Load and performance tests

**None.** No load-test tool is a dependency and no script, CI job or document measures latency or throughput under load; the design review says so in section 17 ("no load test or latency target found", [`docs/design-review.md`](../design-review.md)) and the roadmap lists "latency targets and a load test" in item 20. What exists nearby: every turn records its latency and per-stage durations (`telemetry.latencyMs` and `stages` in the chat reply, and on the trace), and `traceService.latencyByModel()` reports measured latency per model for the model picker. The evaluation suites score answers, not speed.

### 1.12 What happens when a dependency is down

Read from the code, and checked where marked "measured" (section 2).

| Dependency | What the user gets | How it recovers |
|------------|-------------------|-----------------|
| **Model provider** (OpenAI, or a local Ollama) | The offline (rule-based, deterministic) reply, with `fallbackReason: online_model_failed` on the trace; never an error. A classifier failure falls back to the rules (`degradationReason`). | Per model, a circuit breaker ([`shared/circuit-breaker.ts`](../../apps/api/src/shared/circuit-breaker.ts), `compose:<model>`): 3 failures in a row open it for 30 s (`EUNOMIA_BREAKER_FAILURE_THRESHOLD`, `EUNOMIA_BREAKER_RESET_MS`, `breakersFromEnv` in `chat-turn.ts`), during which turns skip the model (`breaker_open`). A 429 with `Retry-After` opens it for exactly that long; an exhausted quota (`insufficient_quota`) opens it **until an operator resets it** and logs an error. `/ready` shows OpenAI or Ollama as "degraded", never not ready. No fallback to a second vendor (roadmap item 20). |
| **PostgreSQL** | **Measured.** Turns fail closed: a turn whose trace or audit record cannot be written is not served. The reply seen was a generic 500 ("Something went wrong on our side. Nothing has changed.", `retryable: true`) in about 30 ms, not a hang. `/ready` answers 503 within a second, because the server lock is lost; the public API answers 503 with `Retry-After: 5`. | The lock is retried with growing waits (section 1.7); readiness returned about 8 s after the database came back in one run (section 2.4); a review run measured about 21 s. The wait depends on how far the lock's growing retry wait has got, up to its 30 s cap, so it varies from run to run. The store checks inside `/ready` kept their cached "ok" for up to 30 s after the database went down; readiness still failed at once only because of the lock. |
| **A platform's own system** (a tool backed by `tools.json`) | 5-second request limit, one retry, then the turn ends as `tool_unavailable` with a fixed reply. | Per tool, a breaker (`tool:<tool or intent>`): after 3 failures in a row the tool is skipped for 30 s, so one platform's failing bin-day system does not stop its balance reads. A broken answer (schema) does not count towards the breaker: it is a fault to fix, not an outage. Not in `/ready`. |
| **Langfuse** | Nothing visible: spans and scores are sent after the reply. | Score sends retry 3 times with backoff and are then dropped (logged); review-queue requests stay in the outbox and are retried for about two days (section 1.2); live spans go through Langfuse's span processor (`LangfuseSpanProcessor` in [`trace/langfuse-telemetry.ts`](../../apps/api/src/trace/langfuse-telemetry.ts)) with its library defaults for batching and dropping, which this repository does not set. `/ready` shows Langfuse "degraded". The API's own trace in PostgreSQL is unaffected. |

**Langfuse and trace overhead.** The API's own trace and policy audit record are written **before** the reply is sent (they are part of "no audit row, no turn"), so their cost is inside every turn's latency; section 2.3 includes it. The Langfuse spans are built while the turn runs and sent in the background; their cost was not measured here, because no Langfuse server could be started (Docker Hub is refused in this workspace, [18-e10-deployment-inventory.md](18-e10-deployment-inventory.md), section 2.3) and Langfuse Cloud would mean a key and an outside service.

## 2. Free local evidence (14 December 2026)

### 2.1 Conditions

Every number below holds **only** for these conditions; it is not a capacity figure for a deployment.

- One shared cloud workspace: 2 CPU cores, 8 GB of memory, Linux; Node.js 22.23.5; the load tool ran **on the same machine** as the API and the database, so they competed for the two cores.
- The API from this branch's base commit, started from source with the image's command (`node --import ../../scripts/legacy-env-guard-preload.mjs --import tsx src/server.ts`), `NODE_ENV=development`, the default installation (`eunomia`) and its mock account data.
- **Model keys empty** (`OPENAI_API_KEY=` and no Anthropic key), Langfuse unset, spend guard off, so every turn was offline: rules and mock data only. No paid call could have been made.
- A **throwaway PostgreSQL 16** (the one installed in the workspace) on port 55471 with its data under `/tmp`, started for this document and removed after it. The shared development server on port 5433 was not used, stopped or changed. Production uses PostgreSQL 17; the difference does not matter for these small reads and writes, but is noted.
- One customer token (`customer-001`), sending "What is my balance?" (reply from the account tool) unless said otherwise.

### 2.2 One offline turn

| Measure | Result |
|---------|--------|
| Start-up to `/health` and `/ready` answering 200 | about 0.9 s (with the TypeScript compile cache warm) |
| Memory of the API process, idle after start-up (resident set size: the memory the process really holds) | about 145 MB |
| 200 turns one after another, four different messages in turn: time measured by the client | p50 4.5 ms, p95 7.9 ms, p99 10.0 ms, slowest 40.9 ms |
| Same 200 turns: the turn's own `latencyMs` (the pipeline, before its records are written) | p50 1 ms, p95 2 ms, p99 4 ms |
| Outcomes of those 200 | 150 `reply_served`, 50 `policy_denied` (the "hello" message), all HTTP 200 |

So an offline turn spends most of its few milliseconds writing its trace and audit records to the database, not answering. With an online model the compose step alone may take up to 12 s (section 1.1); those numbers would be dominated by the provider and were not measured (they would cost money).

### 2.3 A short load test

Tool: [autocannon](https://github.com/mcollina/autocannon) 8.0.0 from npm, installed into a separate folder under `/tmp` (not added to the project). Each run: 20 seconds, the same chat request repeated by a fixed number of parallel connections; per-customer rate limit raised to 1,000,000 a minute for these runs only, so the limiter did not answer instead of the turn. autocannon reports fixed percentiles (p50, p90, p97.5, p99), not p95; p95 lies between its p90 and p97.5.

| Parallel connections | Turns a second (average) | p50 | p90 | p97.5 | p99 | Slowest | Turns in all | Errors and non-200 answers | API memory after |
|----------------------|--------------------------|-----|-----|-------|-----|---------|--------------|----------------------------|------------------|
| 1 | 310 | 2 ms | 4 ms | 6 ms | 7 ms | 29 ms | 6,199 | 0 | about 150 MB |
| 10 | 492 | 19 ms | 26 ms | 32 ms | 36 ms | 64 ms | 9,842 | 0 | about 160 MB |
| 50 | 428 | 108 ms | 160 ms | 177 ms | 185 ms | 210 ms | 8,558 | 0 | about 245 MB |

For comparison, `GET /health` with 10 connections: about 19,900 answers a second, p99 1 ms, so the web server itself is not the limit. After the runs the scratch database held 24,863 trace rows and as many audit rows (58 MB).

What this suggests, to check rather than to trust: throughput stops growing between 10 and 50 connections, and from there extra load only queues (latency rises roughly in step with the connections). The likely cause is that trace and audit writes are made one at a time per process (section 1.8), not the pool's 5 connections; a profile would confirm it. Memory grew under the heaviest run and was not watched for long enough to tell growth from garbage not yet collected.

### 2.4 Faults

| Check | Result |
|-------|--------|
| Rate limit at its default (30 a minute), 35 turns in quick succession | 30 answered 200, 5 answered 429 with `Retry-After: 60` and `errorClass: rate_limited`. |
| Same `Idempotency-Key` sent twice | Second answer 200 with the same trace id and `idempotent-replayed: true`; the same key with a different message answered 422. |
| Scratch PostgreSQL stopped (fast shutdown) while the API ran | `/ready` 503 from the first poll (about 0.1 s), naming `serverLock`; the three store checks still read "ok (database)" from cache until about 30 s later, then "unavailable". A turn sent 2 s in failed in 30 ms with a generic 500, `errorClass: internal`, `retryable: true`, and its reference was the request id (`req-5`), not the turn's trace id; the log showed the trace store's read failing with "connection refused". |
| Scratch PostgreSQL started again after about 40 s down | `/ready` 200 again after about 7.9 s in this run (a review run saw about 21 s), waiting on the server lock's growing retry wait, which is capped at 30 s; the next turn answered 200. The longer the outage, the longer this wait (up to 30 s). |
| Graceful stop with `SIGTERM`, idle | Closed in a few milliseconds, process gone after about 1.2 s (the server lock's polite close, up to 1 s). |
| A database that hangs rather than refuses | **Not run.** It needs freezing the database processes, which this session's safety rules refused, because the shared server's processes run under the same system user. The 3/5/6-second time limits of section 1.1 are what should bound it. |
| A model provider, a platform's system or Langfuse being down | **Not run** as live faults; covered by the existing unit tests (for example `shared/circuit-breaker.test.ts`, `shared/retry.test.ts`, `routes/turn-failure.test.ts`, `trace/langfuse-sink.test.ts`) and described from the code in section 1.12. |

Nothing was left behind: the API and the scratch database were stopped, the scratch data lives under `/tmp`, and `git status` was clean apart from this document.

## 3. Gaps against issue #12

The issue's acceptance criterion: "Measured p95, error rate, recovery and capacity against approved SLOs." Its scope: "Reuse readiness, retry, circuit breaker and spend controls; load and fault testing."

| Area | Today | Gap |
|------|-------|-----|
| **Approved SLOs** | None. The 20-second turn deadline is a draft limit, not a target; the only "SLO" in the docs is the policy-audit check in the evaluation playbook, which is about audit issues, not speed. | No agreed target for latency (p95), error rate, recovery time or capacity, so nothing can be measured *against* one. Choosing them is an owner decision. |
| **Measured p95** | Section 2: offline turns on one workspace machine. | No measurement on a deployment-like machine, none with an online model, none repeatable in CI, none kept over time. No p95 by stage beyond what each trace records. |
| **Error rate** | Every turn's outcome and `errorClass` are traced. | No report of error rate over a period, no alert on it (the quality alerts cover answer quality, not failures), no error-rate figure under load beyond section 2.3's zero. |
| **Recovery** | Readiness, server lock retry, breakers, outbox; measured once for PostgreSQL (section 2.4). | No recovery measurement for a hanging database, a model provider, a platform or Langfuse in a running system; no target recovery time; store checks drop their cached "ok" when the pool loses a connection (section 4, item 7), but when nothing has used the database for 10 s the pool holds no connection to lose, and they can still report "ok" for up to 30 s after the database is gone (the lock covers that case); a database outage gives a generic 500 rather than the dedicated "audit persistence unavailable" 503 and a turn reference. |
| **Capacity** | One process handled about 430 to 490 offline turns a second on two shared cores before queueing (section 2.3). | No capacity with online models, no capacity for several copies, no known bottleneck (serialised writes suspected), pool size fixed at 5 and not justified. |
| **Load testing** | None in the repository. | No load-test script, no repeatable scenario, no CI or scheduled run. |
| **Fault testing** | Unit tests for retry, breakers, deadline, readiness, graceful stop, outbox. | No fault-injection run against the running system (a dependency made slow or down on purpose while traffic flows). |
| **Scale-out** | Single process assumed in several places. | Rate limits, breakers, idempotent replies, inbound replay check and live events are per process (roadmap item 20). Two copies would each allow 30 turns a minute per customer and could run a retried turn twice. |
| **Back-pressure** | Per-customer and per-key rate limits; body limits. | No overall limit on turns in flight or queued writes: under heavy load requests queue in memory without bound; the live-event stream has no limits (section 1.10). |

## 4. Next small PRs

Each is one focused change. **Owner decision** marks a PR that touches an area in [doc 13's "Areas that need an owner review first"](13-e01-extraction-plan.md#areas-that-need-an-owner-review-first) (the classifier and router circuit breaker and ladder, `verify/`, `policy-audit/`, the evaluation gate), spends money (load against paid models, cloud resources), or is reserved for the grant's research work (novel resilience research, [09-grant-evidence-matrix.md](09-grant-evidence-matrix.md)).

1. **Draft SLOs for the owner to approve.** (Draft written, awaiting owner approval: [20-e11-slo-draft.md](20-e11-slo-draft.md).) A short document proposing targets for offline and online turns (p95 latency, error rate, recovery time after a dependency returns, turns a second per copy), each with how it is measured and why that number. Docs only. **Owner decision**: the owner approves the numbers; nothing else in E11 can close without them.
2. **A repeatable offline load script. Done:** [`scripts/load-offline.mjs`](../../scripts/load-offline.mjs). Run `pnpm load:offline` in `eunomia/` (`--help` lists every option and its default). It refuses to run if a model key is set, starts its own throwaway PostgreSQL under `/tmp` on a free port (or takes `--database-url`, refusing the shared one on port 5433), starts the API offline with a private sign-in token made for the run, warms up for 3 s, then runs autocannon 8.0.0 (pinned as a development dependency) for 20 s at 1, 10 and 50 connections with the four messages of section 2.2. It times every reply itself, so it reports a true p95, and writes p50/p95/p99, the slowest reply, error rate, turns a second and API memory, with the commit, CPU count, Node version and durations, as JSON and a markdown table into `load-results/` (not committed). It stops the load, the API and the database on exit, failure and Ctrl+C. Only its unit tests (`scripts/load-offline.test.mjs`) run in CI; the load itself runs by hand, because shared runners make the numbers noisy. Free; no owner decision.
3. **A database fault script.** The same harness, stopping and freezing its own throwaway database during a run and recording `/ready`, error rate and recovery time. Free; no owner decision. Covers the "hanging database" case section 2.4 could not run.
4. **A dedicated reply when the database is down.** Make a turn that cannot write its trace or audit record answer with the existing "audit persistence unavailable" 503 and a `Retry-After`, carrying the turn's trace id, instead of the generic 500 seen in section 2.4. The generic 500 comes from the trace write (`record()` in `apps/api/src/trace/service.ts`), called from `persistTurnOutcomeWithPolicy` in `apps/api/src/routes/turn-outcome.ts` before the policy audit record is written. Neither file is in doc 13's owner-review list, so the change is routine **as long as it stays in those two files**; if it needs a change in `policy-audit/` (for example, to the audit service's own failure reply), that part is an **owner decision**. The change itself would be small.
5. **Find the throughput bottleneck. Done:** [21-e11-throughput-profile.md](21-e11-throughput-profile.md). The serialised trace and audit writes are 90 to 94% busy and are where turns wait, but removing them did not raise throughput; the limit is the API's single JavaScript thread (about 88% busy), whose largest costs are the database round trips and per-request file reads. Originally: profile the 50-connection run (Node's built-in `--cpu-prof`) and write down where time goes; change nothing yet. Free; no owner decision. If it is the serialised writes, a later PR may batch trace writes; any change to the policy audit chain's write order is an **owner decision** (`policy-audit/`).
6. **Limits for the live-event stream.** A cap on open streams per customer and in all, a maximum age, and dropping a stream whose reader falls behind (checking the write's back-pressure). Developer view only, so low risk. No owner decision.
7. **Readiness store checks follow the pool.** (Done: `databaseStoreCheck` in `server.ts`; when the pool reports a lost connection, the next `/ready` reads the database again instead of trusting its cached "ok", at most once a second per store so a burst of errors does not cause a burst of checks. Against a throwaway database that refused new connections while the server lock's own connection stayed up, `/ready` answered 503 within about 0.02 s, where before it stayed 200 for the whole 12 s watched. The gap that remains: a cached answer opens no connection, so once nothing has used the database for 10 s the pool holds no connections (it closes one left unused that long, the `pg` library's default idle limit), even with `/ready` polled every second. With no connection to lose there is no pool error, and the store checks notice only when their cached "ok" runs out, up to 30 s after their last real check; the server lock (about 7 s at worst) is then the only quick signal.) Let a pool connection error clear the 30-second cached "ok" at once, so `/ready` does not depend on the server lock alone to notice a lost database. Small change in `server.ts`. No owner decision.
8. **An overall in-flight limit (back-pressure).** Refuse new turns with 503 and `Retry-After` when more than a set number are already running in the process, so overload gives quick refusals instead of growing queues. The number comes from items 2 and 5. No owner decision for the mechanism; the number follows the SLOs of item 1.
9. **Shared state for several copies.** Move the rate limits, idempotent replies, inbound replay check and model and tool breakers to PostgreSQL (already present), so two API copies behave as one. Several small PRs. The model and tool breakers are not owner-review files; **moving the classifier's own breaker is an owner decision** (`agent/intent-classifier.ts`).
10. **Measure Langfuse overhead.** Run item 2 with a local Langfuse (once its images can be fetched) and compare with Langfuse off; set the span processor's batch and queue limits explicitly. Free locally; **owner decision** if it needs Langfuse Cloud (an outside service and key).
11. **Online-model latency and load.** Measure turns with a real provider and the classifier ladder under load. **Owner decision**: spends money (paid model calls) and touches the classifier ladder's behaviour under load (owner-review area).
12. **Capacity on a deployment-like environment.** Run items 2 and 3 against the chosen cloud target (E10 item 9) with more than one copy. **Owner decision**: cloud resources and cost.
13. **New resilience methods.** Anything beyond the ordinary hardening above, such as adaptive limits learned from traffic, or degrading answers by weighing evidence under load. **Owner decision: grant-reserved** (novel research, [09-grant-evidence-matrix.md](09-grant-evidence-matrix.md)); not designed here.

## 5. Checks run for this document

- The measurements in section 2, under the conditions in section 2.1.
- `pnpm format:check`, `pnpm lint`, `node scripts/check-secrets.mjs` and `pnpm eval:manifest --check` in `eunomia/` before committing.
