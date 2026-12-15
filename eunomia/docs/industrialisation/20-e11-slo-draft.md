# E11 draft service level objectives

> **DRAFT – for the owner (Byron) to approve or change; not in force.**
> Nothing in this document is a promise to anyone, a CI gate or an alert. Every number below is a proposal with its reason. Until the owner approves a target, E11 measures against nothing (issue #12's acceptance criterion needs **approved** targets).

Date: 14 December 2026. Branch `e11/slo-draft`, based on `industrialisation/eunomia` at [`67e1852`](https://github.com/IcodeNet/enterprise-sovereign-hub/commit/67e1852d2328a64bab2848f182f515c6f24052fb) ("docs(eunomia): E11 resilience and performance inventory (#113)").

This is item 1 of section 4 in [19-e11-resilience-inventory.md](19-e11-resilience-inventory.md) ("Draft SLOs for the owner to approve"), part of E11, the operational resilience and performance workstream ([issue #12](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/12)). It is docs only: no code, no CI, no model call, no cloud resource. Every measured number it cites comes from doc 19, section 2, and every limit it cites comes from doc 19, section 1.1, where the code name of each limit is given.

## Words used below

- **SLO** (service level objective): a target the owner agrees for how fast and how reliably the service answers, for example "95 in every 100 offline turns finish within half a second, over the last 30 days". It is an internal target for running the service, not a contract with a customer (that would be an SLA, a service level agreement, which this document does not propose).
- **Measure** (sometimes called an SLI, service level indicator): the number an SLO is about, worked out from real data, for example the share of turns that failed.
- **p95** (95th percentile): sort every request's time from fastest to slowest; p95 is the time that 95 in every 100 requests beat, so only the slowest 5 in 100 took longer. It describes what nearly every user feels, without letting one freak request decide the result. **p50** is the middle (half beat it) and **p99** leaves out only the slowest 1 in 100.
- **Latency**: how long one request takes, from the request arriving to the whole answer being sent.
- **Error rate**: the share of requests that failed because of the service, out of all requests counted.
- **Window**: the stretch of time a target is judged over. A **rolling 30-day window** always means "the last 30 days up to now", so it moves forward every day; a bad day keeps counting for 30 days, then drops out. Thirty days is proposed throughout because it is long enough that one bad hour does not decide the result, and short enough that a lasting problem shows within a month.
- **Error budget**: the amount of failure a target allows. A target of 99.5% good turns allows 0.5% bad ones; that 0.5% is the budget. While budget is left, normal work goes on. When the budget is spent, the target has been missed for the window, and the proposed rule (section 7) is to put reliability work ahead of new features until the window is back within target.
- **Headroom**: the gap between a target and the hard limit or the measured value, so ordinary variation does not break the target.
- **Recovery time**: how long after a dependency (the database, a model provider) comes back the service is ready again.
- **Throughput**: how many turns one copy of the API completes per second. **Copy**: one running API process (one container).
- **HTTP status codes**: the three-digit number every web answer carries. **2xx** means it worked; **4xx** means the request was wrong (for example a bad key or a malformed body) and sending it again unchanged will not help; **429** is the 4xx answer "too many requests", sent when a caller goes over its rate limit; **5xx** means the service itself failed (for example 500 "internal error", 503 "not available right now").
- **Breaker** (circuit breaker): a switch in front of a dependency. After a few failures in a row it "opens" and the service stops calling that dependency for a while, using a fallback instead; after the wait it lets one call through to see whether the dependency is back.
- **Spend guard**: the rules that stop paid model use going over a daily allowance per access code and a monthly spending ceiling; a refused turn gets the offline reply, never an error.
- **Advisory lock**: a lock in PostgreSQL that is just an agreed number, not tied to a table. Each API server holds one (the **server lock**) on its own database connection, so other tools can tell a server is running; if the connection is lost, so is the lock.
- **Load script** and **fault script**: the scripts proposed in doc 19, items 2 and 3. The load script sends many requests in parallel with [autocannon](https://github.com/mcollina/autocannon) (a small open-source tool that does exactly that and reports latency percentiles and requests per second); the fault script stops, and separately freezes (pauses every database process with the operating system's SIGSTOP signal, so connections stay open but nothing answers), its own throwaway database while light traffic runs. **Both are merged**: `pnpm load:offline` ([`scripts/load-offline.mjs`](../../scripts/load-offline.mjs), PR #115) and `pnpm fault:db` ([`scripts/fault-db.mjs`](../../scripts/fault-db.mjs)); neither runs in CI.
- **Offline turn**: a chat turn answered by the rules and the account data only, with no model call. **Online turn**: a turn where a model composes the reply (OpenAI, or a local Ollama model).

## 1. The limits these targets sit under

The targets are set **below** the hard limits already in the code, so a target is missed well before a limit cuts a turn off. From doc 19, section 1.1:

| Limit | Value | What happens at the limit |
|-------|-------|----------------------------|
| Whole chat turn (`DEFAULT_TURN_DEADLINE_MS`) | 20 s | The turn ends as `turn_deadline` with a fixed reply. |
| A turn's trace write (`TURN_TRACE_WAIT_LIMIT_MS`, `TURN_TRACE_WRITTEN_BY_MS`) | 3 s, and never past 23 s after the request arrived | The turn is not served: 503 "audit persistence unavailable" with `Retry-After: 5`, counted as failed (section 2). |
| A turn's trace write when the database cannot be reached (refused, ended, too slow: `isDatabaseUnavailableError`, doc 19 section 4, item 4) | no wait: as soon as the database's error comes back | The same 503 "audit persistence unavailable" with `Retry-After: 5` and the turn's trace id, counted as failed (section 2). Other database errors (a constraint violation, a bug) stay a 500. |
| A turn's policy audit append failing on the database (after its trace is written) | no limit of its own (doc 19, section 4, item 15) | When the policy audit append's database write fails (after the turn's trace is written), the turn is still served without its audit record, and the failure is logged ("policy audit persistence failed"). This is the default. The setting that controls it is the strict audit policy, `EUNOMIA_POLICY_AUDIT_STRICT_OUTCOMES`: a list of turn outcomes that must have an audit record, empty by default; a turn whose outcome is on the list is not served and answers the 503 "audit persistence unavailable" with `Retry-After: 5` instead. Changing it is an owner decision. A turn served this way counts as good in section 2. |
| One tool call (`TOOL_TIME_LIMIT_MS`) | 8 s | The turn ends as `tool_unavailable`. |
| One signed request to a platform (`DEFAULT_LIMITS`) | 5 s | The tool call fails; one retry after 150 ms. |
| Composing with an online model (`COMPOSE_TIMEOUT_MS`) | 12 s (18 s for local Ollama) | The offline reply is served instead. |
| Intent classifier with a model (`DEFAULT_CLASSIFIER_TIMEOUT_MS`) | 4 s per attempt, 1 retry | The rule result is used. |
| Web app waiting for the API (`DEFAULT_UPSTREAM_TIMEOUT_MS`) | 25 s | The web app gives up. |
| Server lock retry wait (`PRESENCE_RETRY_MAX_MS`) | grows to at most 30 s | `/ready` stays 503 until the lock is back. |

## 2. Offline turns (no model)

What is counted: every `POST` chat turn on the chat route and the signed inbound channels that ran with no model (online not allowed, not configured, refused by the spend guard, or its breaker open).

| | Latency | Error rate |
|---|---|---|
| **Measure** | p95 of the time from request in to reply out, as seen by the API (the request log's `responseTime`, section 8), which includes writing the trace and the policy audit record. | Turns the service failed, out of all turns counted. **Failed** means an HTTP 5xx answer, or a turn traced with `errorClass` `internal` or `turn_deadline`. **Not counted as failed**: `policy_denied` (a correct refusal), 429 `rate_limited` (the caller went over its limit), 4xx answers to a malformed request. `tool_unavailable` (a platform's own system is down) is tracked separately and is a decision for the owner (section 9, decision 3). **Audit**: When the policy audit append's database write fails (after the turn's trace is written), the turn is still served without its audit record, and the failure is logged ("policy audit persistence failed"). This is the default. The setting that controls it is the strict audit policy, `EUNOMIA_POLICY_AUDIT_STRICT_OUTCOMES`: a list of turn outcomes that must have an audit record, empty by default; a turn whose outcome is on the list is not served and answers the 503 "audit persistence unavailable" with `Retry-After: 5` instead. Changing it is an owner decision. Such a turn is answered 200 and counts as good; it is not counted as failed. |
| **Proposed target** | **p95 at most 500 ms** | **At most 0.5% failed** (at least 99.5% good) |
| **Window** | Rolling 30 days. | Rolling 30 days. |
| **How measured** | Production: the API's request log (Fastify logs a "request completed" line with `responseTime` and the status code for every request), plus the trace's `outcome` and `errorClass` per turn in PostgreSQL. Before release: the offline load script of doc 19, item 2 (`pnpm load:offline`, merged in [PR #115](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/115)), which reports p50, p95 and p99 from the client side. | Production: the trace table in PostgreSQL (`outcome`, `errorClass`) joined with 5xx answers from the request log, because a turn whose trace could not be written leaves no trace row (doc 19, section 2.4). Before release: the load script's error count (`pnpm load:offline`, merged in PR #115) and the database fault script (`pnpm fault:db`, doc 19, item 3), which reports the error rate and reply codes of turns sent while the database is stopped or frozen. |
| **Why that number** | Measured (doc 19, section 2): p95 about 8 ms for one request at a time, and about 160–177 ms (between autocannon's p90 and p97.5) at 50 parallel connections on two shared cores. 500 ms is about 3 times the loaded figure, to allow for a deployment where the database is on another machine (each turn writes at least two records, and each write then crosses a network) and for a smaller or busier host. It is 40 times below the 20 s turn deadline, and a person reads half a second as "immediate". | Measured: 0 failures in 24,599 load-test turns and 200 single turns (doc 19, sections 2.2 and 2.3). An offline turn has no outside dependency except the database, so its failures are database outages. 99.5% allows about 3.6 hours of total failure in 30 days (0.5% of 720 hours). A tighter 99.9% would allow only about 43 minutes, which a single copy with a single database and no failover (the plan in [`docs/plan.md`](../plan.md) runs one copy at most) cannot promise: one database restart or one bad deployment and its rollback could use it up. |
| **Error budget** | 5% of turns may be slower than 500 ms; that is the definition of p95. If the 30-day p95 goes over 500 ms, the target is missed. | 0.5% of the window's turns. At 1,000 turns a day, about 150 failed turns in 30 days. |

## 3. Online turns (with a model)

> **Provisional.** These depend on the model provider's speed and availability, which this project does not control and has **not measured**: measuring needs paid model calls (doc 19, item 11), which is the owner's decision. They should not be approved until a paid measurement has been made and these numbers checked against it.

What is counted: turns where an online model was allowed and attempted (to compose the reply, or as a classifier rung).

| | Latency | Error rate | Fallback rate |
|---|---|---|---|
| **Measure** | p95 of the time from request in to reply out, as in section 2. | Turns the service failed, defined as in section 2. A turn where the model failed but the offline reply was served is **not** failed: the user got an answer. | Share of attempted online turns that were served the offline reply because the model failed or its breaker was open (`fallbackReason: online_model_failed` or `breaker_open` on the trace). This shows how often users get the plainer answer. Turns the spend guard refused are not counted: that is the budget working, not a fault. |
| **Proposed target** | **p95 at most 8 s** | **At most 0.5% failed** | **At most 5% fell back** |
| **Window** | Rolling 30 days. | Rolling 30 days. | Rolling 30 days. |
| **How measured** | Request log `responseTime`, and the per-stage durations on each trace (`stages`, which separate the classifier and the compose step); [Langfuse](https://langfuse.com) traces for the model call's own time when Langfuse is configured; `traceService.latencyByModel()` for per-model figures. Before approval: doc 19, item 11 (paid). | Trace table and request log, as in section 2. | Trace table (`fallbackReason`), and Langfuse where configured. |
| **Why that number** | Not from a measurement (none exists). It is set from the limits: the compose limit is 12 s, so 8 s leaves 4 s, a third of the limit, for the slowest 5 in 100 that still finish; it is 12 s below the 20 s turn deadline, which also has to hold the classifier (up to 4 s, or 8 s with its one retry) on unclear messages. A p95 at or near 12 s would mean many turns are being cut off and served offline, which the fallback rate would show. | Same as offline: a model failure never fails a turn (it falls back), so online turns should fail no more often than offline ones. | A guess to be checked: a provider that fails 1 call in 20 is having a bad day. The breaker opens after 3 failures in a row for 30 s, so a short outage alone can use a lot of this budget; the measurement may show that 5% is too tight or too loose. |
| **Error budget** | 5% of online turns may take longer than 8 s. | 0.5% of turns. | 5% of attempted online turns. |

Online **throughput** is not proposed: it is set by the provider's own rate limits and by the spend guard (monthly ceiling £3 by default, `EUNOMIA_MONTHLY_CEILING_GBP`), which today would stop paid turns long before any capacity limit.

## 4. The public API

What is counted: calls to the platform API (`routes/public-api.ts`: start a conversation, send a message, read a conversation, confirm and read a write). Today these turns are always offline (the public API has no live composer, `onlineComposer` throws "not available on the public API"), so the targets match section 2, with one difference: messages here may call a platform's own system through a tool.

| | Latency | Error rate |
|---|---|---|
| **Measure** | p95 of `responseTime` per call, all public API routes together. | Calls the service failed: HTTP 5xx, including 503 while the server lock is lost. 4xx (bad key, bad body, 429 over the key's limit) is not counted. |
| **Proposed target** | **p95 at most 1 s** | **At most 0.5% failed** |
| **Window** | Rolling 30 days. | Rolling 30 days. |
| **How measured** | Request log, filtered to the public API routes; the load script of doc 19 item 2 (`pnpm load:offline`, merged in PR #115) if a public API scenario is added to it. | Request log status codes; receipts in PostgreSQL for messages. |
| **Why that number** | Twice the offline target, because a message may make a tool call to a platform's system, which is outside Eunomia: its request limit is 5 s and its tool limit 8 s, so a slow platform can add seconds. 1 s still leaves 4 s below the platform request limit and 19 s below the turn deadline. Not measured yet; doc 19 measured the chat route only. | Same reasoning as section 2: the same database and the same single copy. A platform caller can retry safely (message receipts and write keys, doc 19 section 1.2), so a short outage costs a retry, not a lost message. |
| **Error budget** | 5% of calls may take longer than 1 s. | 0.5% of calls. |

## 5. Readiness and recovery

These are counted per event (each start-up, each outage), not per request.

| | Start-up | Noticing a lost database | Recovery after the database returns | Recovery after a model provider returns |
|---|---|---|---|---|
| **Measure** | Time from process start to `/ready` answering 200. | Time from the database going away to `/ready` answering 503. | Time from the database accepting connections again to `/ready` answering 200. | Time from the provider answering again to online replies being served again. |
| **Proposed target** | **At most 10 s** | **At most 10 s** | **At most 50 s** | **At most 60 s** *(provisional, like section 3)* |
| **Window** | Every start-up in a rolling 30 days. | Every outage in a rolling 30 days. | Every outage in a rolling 30 days. | Every outage in a rolling 30 days. |
| **How measured** | Neither script records it yet: the load and fault scripts (doc 19, items 2 and 3) wait for `/ready` after starting the API but do not report how long that took; in production, the platform's readiness probe history and the log's start-up lines. | The database fault script (`pnpm fault:db`, doc 19, item 3) stops, and separately freezes, its throwaway database and asks `/ready` every 0.1 s. Run of doc 19, item 3, each fault held 40 s (draft target 10 s): 0.05 s for a stopped database, 6.84 s for a frozen one (noticed only by the server lock's heartbeat). | Same script, starting the database again or resuming it. Same run (draft target 50 s): 21.39 s after a stop, 13.32 s after a freeze. In production, the log lines of the server lock being lost and regained. | Not measurable for free; the breaker's open and close lines in the log, once a paid measurement is approved. |
| **Why that number** | Measured about 0.9 s (doc 19, section 2.2). 10 s allows for a slower host and a remote database and is a third of the image's 30 s health-check start period ([doc 18](18-e10-deployment-inventory.md), item 5), so a platform will not count a normal start as a failure. | Measured about 0.1 s (doc 19, section 2.4). **Two signals now, not the server lock alone.** The lock's heartbeat runs every 5 s (`PRESENCE_HEARTBEAT_MS`) and treats no answer within 2 s as a lost lock, so its worst case is about 7 s; 10 s leaves 3 s over that. Since doc 19, item 7, the three store checks inside `/ready` also notice: when the database pool reports a lost connection, the cached "ok" (otherwise kept up to 30 s, `DATABASE_STORE_CHECK_CACHE_MS`) is dropped and the next `/ready` reads the database again (measured about 0.02 s with the lock still held). One gap is left: the pool can only report connections it is holding, and it closes a connection left unused for 10 s (the `pg` library's default idle limit). A `/ready` answered from the cache opens no connection, so polling does not keep one open. After 10 s with no traffic that uses the database, the pool holds nothing to lose, and the store checks notice only when their cached "ok" runs out: up to 30 s after their last real check. In that case the lock, at about 7 s at worst, is the only signal inside this 10 s target. | Measured about 8 s and about 21 s in two runs (doc 19, section 2.4). The worst case by design, read from the code: the lock's retry wait capped at 30 s (`PRESENCE_RETRY_MAX_MS`), plus up to 3 s to open the lock connection, plus up to 5 s for the store checks' cached failure to expire (`DATABASE_STORE_FAILURE_CACHE_MS`), 38 s; and a store check may then wait up to 6 s for a database client (`POSTGRES_TIME_LIMITS`), 44 s in all. (The 30 s cached "ok" does not delay recovery: it only applies after a check passed.) A 45 s target would leave about 1 s of slack, so a slightly slow but healthy recovery would count as a miss; **50 s** is proposed instead, leaving 6 s over the 44 s worst case. A longer recovery would mean the retry design is not working as written. | The compose breaker stays open 30 s (`EUNOMIA_BREAKER_RESET_MS`) then lets one call through; 60 s is two such periods, allowing for one failed probe. **Not covered**: a provider 429 with a long `Retry-After` keeps the breaker open that long, and an exhausted quota (`insufficient_quota`) keeps it open until an operator resets it. Those are excluded from this target and need an operator alert instead (section 9, decision 6). |
| **Error budget** | None: each start-up over 10 s is looked into. | None: each miss is looked into. | One outage in a 30-day window may recover in more than 50 s; a second is a miss. One is allowed because a database that comes back slowly (still replaying its log) may refuse the first lock attempts and push the wait to its 30 s cap. | As section 3. |

## 6. Throughput per copy

| | Offline throughput |
|---|---|
| **Measure** | Turns completed per second by **one** API copy while its offline p95 stays within the section 2 target (500 ms) and its error rate within 0.5%. |
| **Proposed target** | **At least 200 offline turns a second per copy.** |
| **Window** | Not a rolling window: a capacity figure, measured by the load script (doc 19, item 2, `pnpm load:offline`, merged in PR #115) on each release candidate and at least once a month, on a stated machine. The run's conditions (CPU, memory, where the database is, versions) are recorded with the result, because a figure without its machine means nothing. |
| **How measured** | The load script of doc 19, item 2 (`pnpm load:offline`, merged in PR #115): autocannon at increasing parallel connections (for example 1, 10, 50) against a throwaway database with model keys empty; the highest turns-per-second at which p95 and error rate still meet section 2. |
| **Why that number** | Measured 428–492 turns a second on two shared cores, with the load tool competing on the same machine (doc 19, section 2.3). 200 is under half of that, leaving room for a smaller host (a cloud container may get less than two cores) and a remote database. It is also far above expected demand: at the per-customer limit of 30 turns a minute (0.5 a second), 200 a second is 400 customers all sending at their maximum rate at once; at the public API's 600 calls a minute per key (10 a second), it is 20 platform keys at their maximum. |
| **Error budget** | None: a release candidate below 200 a second is a miss and is looked into before release. The suspected bottleneck (writes made one at a time per process, doc 19 item 5) is the first place to look. |

The overall in-flight limit of doc 19, item 8 (refusing new turns quickly when too many are running) was tried and not merged: refusing at once helped callers that wait as `Retry-After` asks but starved turns when callers sent again at once. What to do instead (no limit for now, a short queue of up to 1 s then refuse, or leave it to the hosting platform) is an owner decision recorded there; this target is unchanged by it.

## 7. What happens when a target is missed

Proposed policy, for the owner to approve or change:

1. **Budget left**: normal work.
2. **Budget spent in the window** (a target missed): the next E11 pull requests go to finding and fixing the cause before new features; a short note in [11-execution-checkpoint.md](11-execution-checkpoint.md) says which target, by how much and why.
3. **Budget spent by one incident** (for example a single long outage): a short written review of the incident (what happened, why, what changes), then back to normal work once the fix lands.
4. **A target missed every window for three windows running**: the target itself is reviewed with the owner. It may be wrong, rather than the service.

No alert is proposed yet: alerting is a deployment choice (where logs are kept is undecided, [doc 18](18-e10-deployment-inventory.md), section 1.6). Until then, these targets are checked by reading the measurements, not by an automatic page.

## 8. Gaps before these can be measured in production

Honest list, so approval is not mistaken for measurement:

- **No 30-day report exists.** Nothing today turns the request log and trace table into a 30-day p95 or error rate. A small report script (reading PostgreSQL traces and the request log) is a later free PR.
- **The trace's own `latencyMs` is not the user's wait**: it is measured before the trace and audit records are written (doc 19, section 2.2), so it understates. The request log's `responseTime` is the closer figure; the load script's client-side time is the closest.
- **Logs are not kept anywhere yet** ([doc 18](18-e10-deployment-inventory.md), section 1.6), so a 30-day window of request logs needs a log store chosen with the deployment target ([doc 18](18-e10-deployment-inventory.md), item 9, an owner decision).
- **The load and fault scripts run on one workspace machine, by hand.** The load script (doc 19, item 2, `pnpm load:offline`) and the database fault script (doc 19, item 3, `pnpm fault:db`) are merged, but neither runs in CI (shared runners make timings noisy), so the "before release" measurements above are repeated by hand. The fault script also found that a database stop can crash the API process itself (doc 19, item 14): until that is fixed, a stop that crashes the API is a recovery the targets in section 5 cannot describe, because the platform's restart, not the server lock, decides it. It also found that while the database hangs, turns can get no reply at all (55 of 160 in a 40 s freeze), because the trace and audit writes after the turn deadline wait without a limit (doc 19, item 15); those turns count against the error-rate targets of section 2 but appear in no trace row, only as missing or timed-out replies.
- **Database-loss detection no longer rests on the server lock alone** (section 5; draft, like every target here): since doc 19, item 7, a lost pool connection also makes the `/ready` store checks read the database again at once. After 10 s with no traffic that uses the database (polling `/ready` does not count: a cached answer opens no connection), the pool holds no connection to lose, the store checks can keep their "ok" for up to 30 s, and the lock is still the only fast signal.
- **No deployment exists** ([doc 18](18-e10-deployment-inventory.md), section 3), so every number above is checked against one workspace machine only until doc 19, item 12 runs.
- **Online targets have no measurement** (section 3).

## 9. Decisions for the owner

1. **Approve, change or reject each target** in sections 2–6. None is in force until approved.
2. **Availability level**: 99.5% good turns (about 3.6 hours of failure allowed a month) for a single copy, or 99.9% (about 43 minutes), which would in practice need a second copy and a database with failover.
3. **Does `tool_unavailable` count against Eunomia's error budget?** Proposed: no, tracked separately, because the cause is a platform's own system; but a user still sees a failure.
4. **Approve a paid measurement of online turns** (doc 19, item 11), with a spend limit, before section 3 and the provider part of section 5 are approved.
5. **The missed-target policy** of section 7.
6. **An operator alert for an exhausted model quota** (`insufficient_quota` keeps the breaker open until reset), outside these targets.
7. **Window length**: rolling 30 days throughout, or calendar months to match billing.
8. **Where logs are kept** (the log store, chosen with the deployment target, [doc 18](18-e10-deployment-inventory.md), item 9): needed before any 30-day window of request logs can be measured.
9. **The reference machine for the throughput figure** (section 6): which CPU, memory and database placement the 200-a-second target is judged on (for example the chosen cloud container size with its real database), so runs on different machines are not compared as if they were the same.
10. **The strict audit policy.** When the policy audit append's database write fails (after the turn's trace is written), the turn is still served without its audit record, and the failure is logged ("policy audit persistence failed"). This is the default. The setting that controls it is the strict audit policy, `EUNOMIA_POLICY_AUDIT_STRICT_OUTCOMES`: a list of turn outcomes that must have an audit record, empty by default; a turn whose outcome is on the list is not served and answers the 503 "audit persistence unavailable" with `Retry-After: 5` instead. Changing it is an owner decision. Decide whether the list should name every outcome, so that no turn is served without its audit record, at the cost of more 503s when the database fails between the two writes.
