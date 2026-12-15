# E11 throughput profile: where the time goes at 50 connections

Date: 14 December 2026. Branch `e11/throughput-profile`, based on `industrialisation/eunomia` at [`db08666`](https://github.com/IcodeNet/enterprise-sovereign-hub/commit/db08666019d75e490c38424bc9c730cfc0c063d8) ("test(eunomia): E11 repeatable offline load script (#115)").

This is item 5 of section 4 in [19-e11-resilience-inventory.md](19-e11-resilience-inventory.md), "Find the throughput bottleneck", for E11 ([issue #12](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/12), "Operational resilience and performance"). Doc 19 found that throughput (turns completed per second) stops growing past about 10 parallel connections, and guessed that the cause is the trace and audit writes being made one at a time. This document measures where the time goes and tests that guess. **It changes nothing in the API's behaviour.** The only code change is one option on the load script, so it can pass Node.js flags to the API it starts (section 1.2). No model was called, no cloud resource was used, and the shared development database (port 5433) was not touched.

**Short answer.** The guess is half right:

- **Right:** at 50 connections the one-at-a-time trace writes are busy 94% of the time and the policy audit writes 90%, and a turn spends most of its time waiting in the audit writes' queue: about 78 of its roughly 100 ms (median).
- **Wrong about the limit:** taking both one-at-a-time queues out (in a throwaway experiment) changed throughput by under 2%, within the run-to-run noise, and made the slow tail twice as slow. What limits throughput is the API's **single JavaScript thread** (its event loop, explained below), busy about 83 to 88% of the time, at about 1.9 ms of that thread's time per turn. The biggest single cost on that thread is **talking to PostgreSQL**: 43% of its busy time, mostly the operating-system calls that send each of the 11 or so SQL statements a turn makes. Next come **file reads made on every request** (11%), logging (7%) and memory clean-up (4%). Removing those file reads can lift throughput by about 12% at most (section 3.3); one set of throwaway runs showed more, but a repeat by the reviewer did not, so that gain is not yet established.

Words used below:

- **CPU profile**: a record of which function the program was running, taken about once a millisecond while it runs (a **sampling profiler**). Node.js writes one with `--cpu-prof` when the process stops. It shows where processor time goes, not where the program sits waiting.
- **Self time** of a function: the time the profiler caught that function itself running, not the functions it called. **Total time** (or inclusive time): the time it or anything it called was running. A function with high total but low self time is a route the work goes through; a function with high self time is where the work is done.
- **Flame graph** (or flame chart): a picture of a CPU profile in which each function is a bar as wide as its total time, with the functions it called stacked on it. Chrome DevTools draws one from a `.cpuprofile` file. This document gives the numbers in tables instead.
- **Event loop**: Node.js runs all of a server's JavaScript on **one thread**, taking one ready task at a time (a request arrived, a database answer came back, a timer fired) and running it to the end before the next. So JavaScript work for all requests shares one processor core, however many cores the machine has.
- **Event-loop utilisation**: the share of time that thread is running tasks rather than waiting for something to happen. Near 100%, new work queues up behind it. Measured with Node's `performance.eventLoopUtilization()`.
- **Event-loop delay**: how late a timer fires compared with when it was due. A long delay means one task held the thread for a long time. Measured with Node's `perf_hooks.monitorEventLoopDelay`, which sets a timer every 10 ms; the numbers below have those 10 ms taken off, so they are the lateness alone.
- **Round trip**: the API sends one SQL statement to PostgreSQL and waits for its answer before sending the next. Each round trip costs the API a **system call** (a request to the operating system, here to send bytes over the network) and a task on the event loop when the answer comes back.
- **Serial queue** (`SerialQueue`, [`shared/serial-queue.ts`](../../apps/api/src/shared/serial-queue.ts)): runs one operation at a time, in order. The trace service and the policy audit service each have one, so their writes never overlap. The **busy share** of a serial queue is the share of time an operation is running in it; near 100%, it can take no more work and new turns wait.
- **Wait event**: what a PostgreSQL connection is waiting for at a given moment, shown in the `pg_stat_activity` view (for example `ClientRead`: waiting for the client to send the next statement; `WALSync`: waiting for the write-ahead log, its record of committed changes, to reach the disk).
- **Garbage collection**: Node pausing JavaScript to find and free memory that is no longer used.
- **Heap profile**: like a CPU profile, but sampling where memory is allocated (`--heap-prof`).
- **Throughput, latency, p50 and p95**: as in [doc 19](19-e11-resilience-inventory.md) (turns a second; time per turn; the time half, or 95 in every 100, of turns beat).

## 1. Method

### 1.1 Conditions

Every number here holds only for these conditions; none is a capacity figure for a deployment.

- One shared cloud workspace: **2 CPU cores** (Intel Xeon at 2.30 GHz), 8 GB of memory, Linux 6.18 x64; **Node.js 22.23.5**; **PostgreSQL 16.15**.
- The API at commit `db08666` plus this branch's load-script option (section 1.2), started by [`scripts/load-offline.mjs`](../../scripts/load-offline.mjs) (`pnpm load:offline`) the way its image starts it, offline: model keys empty, Langfuse unset, Ollama unset, so every turn is answered by the rules and mock account data. The per-customer rate limit is raised for the run, as the script always does, so the limiter does not answer instead of the turn.
- A **throwaway PostgreSQL** that the script started under `/tmp` on a free port and removed afterwards, except one experiment (section 3.2) that used a second throwaway PostgreSQL on port 55480, also under `/tmp` and removed afterwards.
- The load (autocannon, in the script's own process), the API and the database all ran **on the same two cores**. Other agents were working in the same workspace at the same time, so the machine was not quiet: the same run repeated minutes apart gave between about 450 and 590 turns a second at 50 connections. **Comparisons below are therefore paired**: the two variants run one after the other, several times, and compared round by round.
- Each measured level ran for 20 seconds (`DEFAULT_DURATION_SECONDS`) after a 3-second warm-up at one connection (`DEFAULT_WARMUP_SECONDS`), sending the script's four chat messages in turn.

### 1.2 The one code change: `--api-node-options`

The load script starts the API with a fixed, short environment, so nothing from the shell can reach it (a model key, for example). To profile the API it needs Node flags, so the script gets one new option:

```sh
pnpm load:offline --connections 50 --api-node-options "--cpu-prof --cpu-prof-dir=/tmp/prof"
```

The value becomes the API process's `NODE_OPTIONS` and nothing else; the shell's own `NODE_OPTIONS` still never reaches the API. It is the only option whose value may start with `--` (Node flags do). It is recorded in the results' conditions. Unit tests in [`scripts/load-offline.test.mjs`](../../scripts/load-offline.test.mjs) cover reading the option, refusing an empty value, refusing a `--`-value for any other option, and the API's environment with and without it. The README's load-script section explains it.

### 1.3 What was run

| Run | What it measures | How |
|-----|------------------|-----|
| A. Baseline | Throughput and latency at 1, 10 and 50 connections, no profiling | `pnpm load:offline` |
| B. CPU profile | Where the API's processor time goes at 50 connections | `--api-node-options "--cpu-prof … --import <probe>"`; the profile covers the whole run and was cut to the 50-connection window (18.5 s of samples, leaving out start-up, warm-up and shutdown) |
| C. Event loop | Utilisation and delay, once a second | A small preload file (not committed) passed with `--import`, using `performance.eventLoopUtilization()` and `monitorEventLoopDelay({ resolution: 10 })` |
| D. Database timing | Every SQL statement's start and end as the API sees them, and time waiting for a pooled connection | The same preload, wrapping the `pg` driver's `Client.prototype.query` and `Pool.prototype.connect` to record times only; at 50 and, for comparison, 10 connections |
| E. Database waits | What the database connections were waiting for | `pg_stat_activity` on the throwaway database, about 12 snapshots a second for 14 s in the middle of the 50-connection level (840 connection samples) |
| F. Processor use per process | API, PostgreSQL and load tool, in cores | The kernel's per-process CPU counters (`/proc/<pid>/stat`) at the start and end of the same 14 s |
| G. Heap profile | What memory is still held at the end | `--api-node-options "--heap-prof …"` at 50 connections |
| H. Experiments | Whether removing a suspected cost raises throughput | Section 3.2; each run against an unchanged baseline, in alternation |

The profile and timing files (1.2 MB of CPU profile, 16 MB of statement timings, 124 KB of heap profile) are not committed; they are summarised below. Profiling cost little: run B gave 474 turns a second against 468 in run A, though the statement-timing wrapper of run D cost about a tenth of throughput at 10 connections (494 against about 550 to 600).

## 2. Findings

### 2.1 Baseline (run A)

| Connections | Turns a second | p50 | p95 | p99 | Slowest |
|-------------|----------------|-----|-----|-----|---------|
| 1 | 422 | 2.1 ms | 3.7 ms | 5.8 ms | 23 ms |
| 10 | 554 | 17.6 ms | 23.8 ms | 29.2 ms | 60 ms |
| 50 | 468 | 103.3 ms | 140.7 ms | 216.1 ms | 279 ms |

The same shape as doc 19, section 2.3: throughput peaks near 10 connections and falls a little at 50, while latency grows about in step with the connections (queueing). Repeated runs at 10 and 50 connections later gave 579 to 597 and 508 to 530 turns a second: the noise from the shared machine is about ±10%.

### 2.2 The machine is not full; the API's one thread nearly is (runs C and F)

| Measure, 50 connections | Value |
|-------------------------|-------|
| Processor use, API process | 0.68 of a core |
| Processor use, PostgreSQL (all its processes) | 0.46 of a core |
| Processor use, load tool | 0.04 of a core |
| **All three** | **1.18 of the 2 cores** |
| Event-loop utilisation (busy share of the API's JavaScript thread), mean over the level | **0.88** (0.84 at 10 connections) |
| Share of CPU-profile samples in which the thread was idle | 17% (so busy 83%) |
| Event-loop delay, mean | 0.16 ms |
| Event-loop delay, worst 99th percentile in any second | 7 ms |
| Event-loop delay, worst single delay | 9 ms |

So about 0.8 of a core was free, but the API's JavaScript thread was busy close to nine-tenths of the time. The delays are short: no single task holds the thread for long. The thread is not blocked by one slow thing; it is kept busy by many small ones, about 1.9 ms of its time per turn (0.88 of a second of thread time ÷ about 470 turns).

(Utilisation counts wall time, including moments when the operating system has paused the thread to run PostgreSQL on the same core; that is why it reads higher than the API's 0.68 cores.)

### 2.3 Where the API's thread spends its time (run B)

Shares of the thread's **busy** time in the 50-connection window. "Total" counts a sample once if any function of the group was on the call stack; groups overlap, so they do not add up to 100%.

| Group | Total time | What it is |
|-------|-----------|------------|
| **Talking to PostgreSQL** (`pg`, `pg-pool`, `pg-protocol` and the socket writes they make) | **43.2%** | Of which **35.9% is the two system calls that send bytes**, `writev` (23.8%, self) and `writeBuffer` (12.1%, self): one or more per SQL statement |
| Policy audit append (`append` in `policy-audit/postgres-policy-audit-store.ts`, with its database calls) | 17.7% | Five round trips per turn (section 2.4) |
| Trace writes (`trace/postgres-trace-repository.ts` and `trace/service.ts`, with their database calls) | 12.1% | Four or five round trips per turn |
| **File reads made on every request** | **10.7%** | `readInstance` and `installationSettings` in [`domain/domain-pack.ts`](../../apps/api/src/domain/domain-pack.ts) read and parse the installation's `instance.json` with `readFileSync`, several times per turn (8.2%); `hasCorpus` in [`knowledge/corpus-faq.ts`](../../apps/api/src/knowledge/corpus-faq.ts) checks two paths with `existsSync`; `readMaintenance` in [`shared/maintenance.ts`](../../apps/api/src/shared/maintenance.ts) tries to open the maintenance switch file on every request (deliberate, so the switch takes effect at once) |
| **Logging** (pino, its log redaction in `trace/log-redaction.ts`, and sonic-boom's writes to standard output) | **7.1%** | The script discards the API's output, but each log line is still built, redacted and written |
| Fastify, the web server, by self time | 3.0% | Routing, hooks, reply serialisation (`serialize` 1.2%) |
| Agent: classifying and composing the offline reply (`agent/`) | 5.4% | The actual "answer the question" work |
| **Garbage collection** | **4.3%** | |
| Rate limiter (`take` in `shared/rate-limit.ts`) | 1.8% | A load-test artefact: the limit is raised to a million a minute for one customer, so the sliding window keeps every turn of the last minute (tens of thousands) and filters that list on each turn |
| zod (request validation) | 1.4% | |
| **Policy-audit hashing** (`computePolicyAuditEntryHash` in `policy-audit/chain-helpers.ts`, including `crypto.createHash`) | **0.6%** | Hashing is cheap; the audit write's cost is its round trips |
| **JSON** | **about 2.5% at most** | V8's profiler does not show `JSON.stringify` or `JSON.parse` as their own entries; their cost is counted in the self time of the functions that call them. The callers that do JSON work have small self times: `serialize` (Fastify) 1.2%, `readInstance` 0.5%, `insertOnce` 0.4%, `append` 0.4%, so JSON is at most about 2.5% |
| **Tracing libraries** (`@opentelemetry`, `@langfuse`) | **0.0%** | Loaded, never called: Langfuse is unset in an offline run. Their cost with Langfuse on is still unmeasured (doc 19, section 4, item 10) |
| verify/ | 0.1% | |

Top functions by **self time** (share of busy time):

| Self time | Function | Where |
|-----------|----------|-------|
| 23.8% | `writev` | system call: send several buffers on a socket (the `pg` driver, extended-query statements) |
| 12.1% | `writeBuffer` | system call: send one buffer (the `pg` driver, plain statements such as `begin` and `commit`) |
| 6.5% | `readFileUtf8` | system call: read a whole file (`readFileSync` of `instance.json`) |
| 4.3% | garbage collector | |
| 4.2% | `writeString` | system call: write a log line to standard output (sonic-boom) |
| 2.5% | `openFileHandle` | system call: open a file (`readMaintenance`) |
| 2.2% | chat route handler | `routes/chat.ts` |
| 1.9% | `(program)` | V8 and Node work not tied to a JavaScript function |
| 1.9% | `runMicrotasks` | resuming `await`ed code |
| 1.7% | `take` | `shared/rate-limit.ts` (load-test artefact, above) |
| 1.2% | `serialize` | Fastify reply |
| 1.2% | `addFields` | `pg` driver, reading a result's columns |

Top functions by **total time**, the application's own (the rest are Node and library frames on the same routes):

| Total time | Function |
|-----------|----------|
| 17.7% | `append` (policy audit, PostgreSQL store) |
| 17.6% | the chat route handler (`routes/chat.ts`) |
| 11.7% | `insertOnce` (trace, PostgreSQL repository) |
| 9.6% | `run` (`routes/chat-turn.ts`) |
| 9.3% | the turn telemetry wrapper (`trace/turn-telemetry.ts`) |
| 7.9% | `readInstance` (`domain/domain-pack.ts`) |
| 5.9% | `installationSettings` (`domain/domain-pack.ts`) |
| 4.1% | `redactMessageArgs` (`trace/log-redaction.ts`) |
| 2.3% | `defaultFaqSource` (`knowledge/corpus-faq.ts`) |
| 2.2% | `runAgent` (`agent/eunomia-agent.ts`) |
| 1.9% | `classifyIntent` (`agent/intent-classifier.ts`) |

### 2.4 The database round trips (runs D and E)

Statements per turn at 50 connections (16 s window, 7,190 turns):

| Statement | Per turn | Mean time as the API sees it |
|-----------|----------|------------------------------|
| `begin` | 2 | 0.32 ms |
| `commit` | 2 | 0.52 ms |
| `select record from traces where trace_id = $1` (the trace "already written?" check) | 1 | 0.44 ms |
| `insert into traces …` | 1 | 0.43 ms |
| `insert into trace_checks …` | 0.5 | 0.49 ms |
| `select pg_advisory_xact_lock($1)` (the audit chain lock) | 1 | 0.38 ms |
| `select entry_hash from policy_audit order by seq desc limit 1` | 1 | 0.44 ms |
| `insert into policy_audit …` | 1 | 0.41 ms |
| `select goal_id, … ` (the goal store) | 1 | 0.61 ms |
| `select record from approvals …` | 0.25 | 0.53 ms |
| **All statements** | **about 11** (10.75) | **4.8 ms per turn in all** |
| Waiting for a pooled connection | 4.25 checkouts | 0.05 ms mean |

Each statement takes 0.3 to 0.6 ms from the API's side, although PostgreSQL does very little for these small reads and writes: most of that time is the network hop on a busy machine and waiting for the API's busy thread to pick up the answer. The pool of 5 connections is not the limit (a checkout waits 0.05 ms on average).

The two serial queues, as measured from the statement times:

| Queue | Busy share, 50 connections | Busy share, 10 connections | One operation, mean (50 / 10 connections) |
|-------|---------------------------|----------------------------|--------------------------------------------|
| Trace write (check + insert transaction) | **94.1%** | 87.0% | 2.09 ms / 1.71 ms |
| Policy audit append (one transaction of 5 statements) | **90.4%** | 88.9% | 2.01 ms / 1.76 ms |

At 50 connections, the time between a turn's trace write finishing and its audit append starting is 78 ms at the median (11 ms at 10 connections): **most of a turn's latency is waiting for its place in the audit queue.** Both queues run a little over 2 ms per operation, which by itself would cap throughput near 480 turns a second; and because each operation is a chain of round trips, it gets slower as the API's thread gets busier (1.71 → 2.09 ms), which is why throughput falls slightly from 10 to 50 connections.

What PostgreSQL was doing (840 connection samples from `pg_stat_activity`):

| Wait event | Share | Meaning |
|------------|-------|---------|
| `Client` / `ClientRead` | 93.6% | Waiting for the API to send the next statement (76% outside a transaction, 18% inside an open one) |
| running on the processor | 4.2% | |
| `IO` / `WALSync` | 2.0% | A `commit` waiting for its record to reach the disk |
| `LWLock` / `WALWrite` | 0.2% | |
| `Lock` (any, including the audit chain's advisory lock) | **0%** | Never seen: the in-process queue already makes appends wait their turn, so the database lock is never contended |

The database is almost always waiting for the API, not the other way round.

### 2.5 Memory (run G)

The heap profile, taken when the API stopped after the 50-connection level, held about 31 MB of sampled live memory, mostly loaded and compiled code (`compileSourceTextModule`, tsx, source maps). Nothing from the trace or audit code stood out. The process's resident memory after the 50-connection level varied between about 175 and 300 MB from run to run, the same range as doc 19; a 20-second run cannot tell slow growth from memory not yet cleaned up, so a longer soak run remains open.

## 3. The hypothesis, tested

### 3.1 What doc 19 guessed

"Throughput stops growing because trace and audit writes are made one at a time per process."

### 3.2 Experiments

Each experiment changed the code or the database **in a separate, throwaway copy** (a detached git worktree under `/tmp`, removed afterwards). None of those changes is in this PR. Each variant was run alternately with an unchanged baseline, 50 connections, 20 s each.

| Experiment | What was changed (throwaway) | Baseline, turns a second (3 rounds) | Variant | Change in throughput |
|------------|------------------------------|-------------------------------------|---------|----------------------|
| 1. No in-process queues | `TraceService.record` and `PolicyAuditService.record` stop using `SerialQueue` (the audit chain's database advisory lock still keeps appends in order) | 564, 594, 550 (mean 569) | 629, 545, 560 (mean 578); p50 34 to 40 ms but **p95 239 to 282 ms** (baseline 113 to 117 ms) | **+1.6%** (noise) |
| 2. Faster commits | A throwaway PostgreSQL with `synchronous_commit = off` (a commit no longer waits for the disk) | the same three rounds | 596, 542, 588 (mean 575) | **+1.0%** (noise) |
| 3. Cache the per-request file reads | `readInstance` keeps each `instance.json` after the first read; `hasCorpus` keeps its answer | 446, 511, 451 (mean 469) | 581, 583, 555 (mean 573) | +22% in these three rounds (+14% to +30%), **not a finding**: the reviewer's five paired rounds of the same change gave +3% on average, from −29% to +33%; see the limit below |

Removing only the trace queue (an earlier single run, 10 then 50 connections) gave 510 turns a second at 50 connections, the same as unchanged runs of that shape (508 to 530).

### 3.3 Verdict

- **Confirmed:** the one-at-a-time trace and audit writes are close to full (94% and 90% busy) and are **where turns wait**. They set the latency: most of a turn's 100 ms at 50 connections is spent in the audit queue.
- **Refuted as the throughput limit:** removing both queues did not raise throughput (+1.6%, within noise) and doubled the p95, because turns then pile up on the database's advisory lock and the 5 pooled connections instead. Making commits faster did not help either (+1.0%).
- **The limit is the API's single JavaScript thread.** It is 83 to 88% busy at about 1.9 ms per turn. Its biggest costs are the ~11 database round trips per turn (43% of its busy time, mostly system calls to send each statement), the per-request file reads (11%), logging (7%) and garbage collection (4%). JSON (at most about 2.5%), policy-audit hashing (0.6%) and tracing libraries (0% offline) are small.
- **What caching the file reads can give, at most.** They are about 10.7% of the thread's busy time. If the thread is the limit, removing them lets it do 1 ÷ (1 − 0.107) ≈ 1.12 times as many turns: **about +12% at most**, and less if the queues or the database then bite. Experiment 3's +22% (three rounds) is above that bound and the reviewer's five rounds gave +3% on average with a spread of −29% to +33%, so on this shared, noisy machine the real gain is somewhere between nothing and about 12%. Measuring it needs a quiet machine and more rounds.
- The serial queues and the thread limit sit close together (both near 480 to 580 turns a second on this machine), so a fix to one alone moves throughput only until the other bites. Fewer round trips help both at once: each one costs the thread a system call and makes a queued write take longer.

## 4. Next PRs

Each is one focused change. **Owner decision** marks one that touches [doc 13's "Areas that need an owner review first"](13-e01-extraction-plan.md#areas-that-need-an-owner-review-first). None needs money or cloud resources.

1. **Stop re-reading installation files on every turn. Done** (branch `e11/cache-file-reads`). `readInstance` ([`domain/domain-pack.ts`](../../apps/api/src/domain/domain-pack.ts)) now reads and parses each `instance.json` once per process, and `hasCorpus` ([`knowledge/corpus-faq.ts`](../../apps/api/src/knowledge/corpus-faq.ts)) checks its two paths once per installation folder (a "no" caused only by a missing `instance.json` is not kept, like a failed read). Both keep their answers by the file's or folder's absolute path, so two installations, or the same installation name in two different `clients/` folders (as tests make, one fresh temporary folder each), never share an answer. A missing or unreadable `instance.json` is not kept, so the next call tries again; the kept file is frozen so no caller can change it for the next.
   - **An edit needs a restart.** No document, runbook ([`rollback.md`](../runbooks/rollback.md) included) or test relied on a live edit of `instance.json`, and in the API image `clients/` is read-only ([doc 18](18-e10-deployment-inventory.md), section 4, item 5), so a change there is a new image and a restart anyway. The domain packs, `tools.json` and the FAQ corpus were already read once per process; `instance.json` now behaves the same. Re-reading when the file's modification time changes was measured and not chosen: one `statSync` call cost about 0.7 microseconds against about 2.9 for `readFileSync` plus `JSON.parse` of a typical 0.5 KB `instance.json` (two hundred thousand calls each, on this workspace), so it would keep about a quarter of the cost.
   - **The installation's files are now in a mixed state.** Read once per process, so an edit needs an API restart: `instance.json` (branding, placeholders, locale, allowances, router, domain), whether the installation has a corpus, the corpus itself, `tools.json` and the domain packs. Still read on every call, so an edit is seen at once: `theme.json` ([`domain/platform-theme.ts`](../../apps/api/src/domain/platform-theme.ts)), `logo.json` ([`domain/platform-logo.ts`](../../apps/api/src/domain/platform-logo.ts)) and the test profiles file ([`domain/profiles.ts`](../../apps/api/src/domain/profiles.ts)). The developer view's installation panel (`/v1/dev/installation`) can therefore show an edited theme or logo next to the branding and locale from before the edit, until a restart. The restart is noted in the README, [doc 18](18-e10-deployment-inventory.md) (section 1.3), [`rollback.md`](../runbooks/rollback.md) (section 3) and [`installation-extraction.md`](../installation-extraction.md) (item 1 of its order of work).
   - **Measured** with `pnpm load:offline --connections 50` (20 s after a 3 s warm-up, its own throwaway PostgreSQL), unchanged code and this change run alternately, three paired rounds, on the same shared two-core workspace as section 1.1 (load average about 2, so other work was running):

     | Round | Before, turns a second | After, turns a second | Change | p50 before / after | p95 before / after |
     |-------|------------------------|-----------------------|--------|--------------------|--------------------|
     | 1 | 535.3 | 562.5 | +5.1% | 91.6 / 85.1 ms | 123.0 / 123.3 ms |
     | 2 | 509.8 | 592.4 | +16.2% | 94.0 / 79.7 ms | 132.1 / 114.9 ms |
     | 3 | 543.9 | 519.9 | −4.4% | 86.7 / 88.7 ms | 134.2 / 149.1 ms |
     | **Mean** | **529.7** (509.8 to 543.9) | **558.3** (519.9 to 592.4) | **+5.4%** (−4.4% to +16.2%) | 90.8 / 84.5 ms | 129.8 / 129.1 ms |

     The mean is within the expected bound (up to about +12%, section 3.3), but one round of three went the other way and the round-to-round spread (about ±10%, section 2.1) is larger than the gain, so this still does not establish the size of the gain; it shows no loss. No errors in any run. A quiet machine and more rounds are still needed to pin it down. Not an owner-review area. No owner decision.
2. **Fewer round trips per trace write. Done** ([PR #126](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/126); the race where another transaction holds the same trace id, and the write recovers the row with a second read, is tested in [`trace/postgres-trace-repository.test.ts`](../../apps/api/src/trace/postgres-trace-repository.test.ts) since [issue #128](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/128)). A trace write was up to 4 round trips plus one per check verdict: the "already written?" `select` in `TraceService.write` ([`trace/service.ts`](../../apps/api/src/trace/service.ts)), then `begin`, the trace's `insert`, one `insert` per verdict and `commit` in `insertOnce` ([`trace/postgres-trace-repository.ts`](../../apps/api/src/trace/postgres-trace-repository.ts)). It is now **one statement, so one round trip**, whatever the number of verdicts and also for a trace id already kept.
   - **How.** The `select` before the write is gone: `insertOnce` already keeps a trace only if its id is new and returns the one kept otherwise, so the read asked the database the same question twice. `insertOnce` sends one statement built as a **CTE** (a "common table expression": a statement made of named steps, `with kept as (...), checks as (...) select ...`, that PostgreSQL runs as one). Its first step inserts the trace with `on conflict (trace_id) do nothing`; its second inserts every check verdict, passed as two arrays (verifier ids and verdicts) and turned back into rows with `unnest`, but only for a trace the first step inserted; its last part says whether the trace was inserted and, if not, returns the record already kept. One statement is atomic by itself (all of it is kept, or, if any part fails, none of it), so no `begin` and `commit` are needed.
   - **What did not change.** The rows stored, column for column, for no verdicts, one and many (tested against the old statements, kept in the test file as `insertOnceOneStatementAtATime`); a repeated trace id (nothing added or changed, the kept record returned with `inserted: false`, nothing published to Langfuse); a verifier listed twice (its first verdict kept); a failed write (an error, and neither the trace nor any verdict kept); the one-at-a-time queue, the turn's 3-second trace wait and its cancellation ([doc 19](19-e11-resilience-inventory.md), section 4, item 15); the lost-connection listener (`watchPoolErrors`, which listens on every connection the pool opens, so also on the one this statement borrows); the schema (no migration). If another write keeps the same trace id after the statement began, its row is not in the statement's view; the repository then reads it, as before.
   - **Statements per turn**, counted with PostgreSQL's `pg_stat_statements` (which counts every statement the server runs) on a throwaway PostgreSQL under `/tmp` (port 55490, removed afterwards), 50 connections for 10 seconds with no warm-up, turns counted as rows added to `traces` (3,136 before, 3,236 after). The counts leave out one internal check PostgreSQL makes itself for the verdicts' foreign key (about 0.5 a turn, the same before and after), which is not a round trip.

     | | Before | After |
     |---|---|---|
     | Trace write | 4.51 (`select`, `begin`, `insert`, 0.51 verdict `insert`s, `commit`) | **1** |
     | Policy audit append (unchanged, item 3) | 5 | 5 |
     | Goal read, approvals read | 1.25 | 1.25 |
     | **All statements per turn** | **10.77** | **7.25** |

   - **Throughput**, `pnpm load:offline --connections 50` (20 s after a 3 s warm-up, its own throwaway PostgreSQL), before and after run alternately, three rounds, on the same shared two-core workspace as section 1.1 but busier (load average 3.1 to 3.9: other agents' work was running):

     | Round | Before, turns a second | After, turns a second | Change | p50 before / after | p95 before / after |
     |-------|------------------------|-----------------------|--------|--------------------|--------------------|
     | 1 | 381.4 | 438.8 | +15.0% | 126.7 / 111.5 ms | 181.8 / 169.5 ms |
     | 2 | 614.0 | 582.5 | −5.1% | 78.5 / 83.7 ms | 108.9 / 110.6 ms |
     | 3 | 506.9 | 384.7 | −24.1% | 96.5 / 125.4 ms | 132.0 / 174.8 ms |
     | **Mean** | **500.8** | **468.7** | **−6.4%** (−24.1% to +15.0%) | | |

     **No throughput change can be read from these runs.** The rounds differ from each other by up to 60% within the same code (381 to 614 turns a second before), far more than any gain this change could make: removing 3.5 of 10.8 round trips frees at most about a third of the 43% of the thread's busy time spent talking to PostgreSQL (section 2.3), about 14% of that time, which would let the thread do about 1 ÷ (1 − 0.14) ≈ 1.16 times as many turns: **about +16% at most**, and less if the policy audit queue then limits first (section 3.3). No errors in any run. The measured result is the round-trip count above; the throughput effect needs a quiet machine and more rounds.
   - Not an owner-review area. No owner decision.
3. **Fewer round trips per policy audit append** (`policy-audit/postgres-policy-audit-store.ts`): today 5 statements (`begin`, lock, read last hash, insert, `commit`) inside the one-at-a-time queue. They could become one or two (for example one statement that takes the lock, reads the last hash and inserts). The hash chain's order and content must not change. **Owner decision** (`policy-audit/`). After item 2 it is the largest group of round trips left: measured at **5 statements a turn** of the 7.25 (table in item 2), against 1 for the trace write. Not changed by item 2, because `policy-audit/` is an owner-review area; whether and how to do it is for the owner to choose.
4. **Re-read the maintenance switch at most once a second** (`shared/maintenance.ts`), instead of opening the file on every request. This is a small change in how fast the switch takes effect (up to a second), so it needs a yes from whoever owns operations; it is not an owner-review area. About 3% of the thread's time.
5. **Load script tidy-ups** (`scripts/load-offline.mjs`): spread turns over several customers so the raised rate limit's window does not grow to tens of thousands of entries (1.8% of the thread's time, a test artefact); and resolve `--out` so an absolute path is used as given (today it is placed under `eunomia/`). Free; no owner decision.
6. **Logging cost**: 7% of the thread's time at the default log level, for a run whose output is discarded. Measure the same run at the `warn` level before deciding whether per-turn log lines should be fewer or cheaper. Free; no owner decision.
7. **Feed the in-flight limit** ([doc 19](19-e11-resilience-inventory.md), item 8: built with 20 turns in flight per process, twice the knee measured here, and measured there; not recommended for merging, because it helps only callers that honour `Retry-After`) (doc 19 item 8): on this machine one API copy completes about 470 to 590 offline turns a second, and past about 10 turns in flight extra load only adds waiting. The limit's number should follow the owner-approved SLOs ([20-e11-slo-draft.md](20-e11-slo-draft.md)).
8. **Batching trace writes**, doc 19's earlier idea, is now lower priority: it would help only by cutting round trips, which item 2 does more simply. Running more than one API process per machine would use the free core, but needs the shared state of doc 19 item 9 first.

## 5. Checks run for this document

- The runs in section 1.3 and the experiments in section 3.2, under the conditions in section 1.1.
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test` (including the new load-script tests), `node scripts/check-secrets.mjs` and `pnpm eval:manifest --check` in `eunomia/` before committing.
