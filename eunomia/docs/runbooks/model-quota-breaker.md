# Runbook: a model is off because its quota ran out

A **runbook** is a step-by-step procedure written in advance, to follow under pressure. This one covers the **model quota breaker**.

A **circuit breaker** stops calls to a dependency that is failing (here, an online model). When a provider answers that the account's quota or credit is exhausted (the provider's error code `insufficient_quota`), Eunomia opens that model's breaker and serves the offline (rule-based) reply instead. Retrying cannot help until someone adds credit or raises the limit.

Part of E11, item 9 of section 4 in [19-e11-resilience-inventory.md](../industrialisation/19-e11-resilience-inventory.md) ("doc 19" below). The code is in [`shared/circuit-breaker.ts`](../../apps/api/src/shared/circuit-breaker.ts).

## How it behaves

- **With a database** (the normal case), the open breaker is kept in the table `dependency_breakers`. Every API copy on that database stops calling the model, not just the copy that got the error.
- **It closes by itself after 1 hour** (`QUOTA_BREAKER_SHARED_MS`), on the database's clock. Each copy then tries the model again. If the quota is still exhausted, the first call opens the breaker again for another hour.
- **A restart does not close it.** The row is in the database, and every copy obeys it until it closes.
- **Without a database** (or in tests that use a trace file), the breaker lives only in that process's memory. It stays open until that process restarts.
- **If the database write fails when the breaker opens**, only the copy that got the error knows about it, and that copy keeps the model off until it restarts. Section 5 covers this case.

The 1-hour value is a default that is waiting for an owner decision.

## 1. Is a quota breaker open?

Any one of these tells you:

- **The log at the moment it opened:** an error with `errorClass: "model_quota_exhausted"` and the message "model provider quota exhausted; online mode off for this model until its breaker closes: after 1 hour if the database recorded it, otherwise at the next restart; an operator can reset it sooner". Only the copy that got the provider's error logs this.
- **The log when an API copy starts:** a warning with `quotaBreakers` (the list of models, and when each closes) and the message "model quota breakers still open from before this start ...".
- **Turn traces:** while the breaker is open, turns that ask for that model show `fallbackReason: "breaker_open"` (on the copy that got the error itself: `model_quota_exhausted` for that turn).
- **The table itself:**

```sql
select breaker_name, reason, open_until, open_until - clock_timestamp() as closes_in
from dependency_breakers
where open_until > clock_timestamp()
order by breaker_name;
```

A quota breaker has `reason = 'insufficient_quota'` and a name such as `compose:gpt-4o-mini` (`compose:` followed by the model id). Other rows are ordinary breakers: three failures in a row (30 s), or a provider's `Retry-After`.

## 2. When to reset it

Reset it only **after the quota problem is fixed**: credit added, a spending limit raised, or a new key with quota deployed. Check on the provider's billing or usage page first.

If you reset it before then, the next call gets the same error and the breaker opens again for another hour. That costs nothing, but it adds a log line.

If nobody resets it, it closes by itself within an hour of opening.

## 3. How to reset it

Delete its row, with the model's breaker name:

```sql
delete from dependency_breakers
where breaker_name = 'compose:<model>' and reason = 'insufficient_quota';
```

To close every quota breaker at once:

```sql
delete from dependency_breakers where reason = 'insufficient_quota';
```

Every API copy closes the breaker the next time it reads the table, within about a second (`SHARED_BREAKERS_REFRESH_MS`). No restart is needed.

**Without a database**, restart the API process instead.

## 4. Check afterwards

- Run the query in section 1 again: the row should be gone.
- Send one turn that asks for that model. Its trace should show the model was called (`modelMode.used: "online"`), not `breaker_open`.

## 5. The breaker opened but the database did not record it

When a quota breaker opens, the copy that got the error writes its row to `dependency_breakers`. If that write fails (the database is down, slow or refusing connections), that turn's own trace write usually fails too: the turn is answered only if the database recovers in time; otherwise the user gets the 503 "audit persistence unavailable" (a "try again shortly" answer, with `Retry-After: 5`). Either way:

- **the copy that got the error keeps the model off until it restarts**. It does not close after 1 hour, and deleting rows does not close it, because it has no row;
- **the other copies keep calling the model**, until each gets the same quota error itself and opens its own breaker.

**How to spot it.** On one copy, two log lines close together, from the same turn:

1. a warning with `breakerAction: "open"` and the message "shared breaker store failed; this copy's own breakers still apply";
2. then the error with `errorClass: "model_quota_exhausted"` described in section 1.

The query in section 1 shows no row for that model, yet that copy's turns still show `fallbackReason: "breaker_open"`.

**What to do.**

1. Get the database answering again first (the warning's `err` field says why the write failed).
2. Fix the quota, as in section 2.
3. Restart the copy that logged the two lines. A restart is the only way to close this breaker on that copy. If the quota is still exhausted, the restarted copy opens the breaker again at its first call to the model, this time with a row in the table.

If the quota is not fixed yet, there is no hurry: the model is off on that copy, which is what you want while the quota is gone. Restart it once the quota is fixed.
