# Runbook: a model is off because its quota ran out

A **runbook** is a step-by-step procedure written in advance, to follow under pressure. This one covers the **model quota breaker**.

A **circuit breaker** stops calls to a dependency that is failing (here, an online model). When a provider answers that the account's quota or credit is exhausted (the provider's error code `insufficient_quota`), Eunomia opens that model's breaker and serves the offline (rule-based) reply instead. Retrying cannot help until someone adds credit or raises the limit.

Part of E11, item 9 of section 4 in [19-e11-resilience-inventory.md](../industrialisation/19-e11-resilience-inventory.md) ("doc 19" below). The code is in [`shared/circuit-breaker.ts`](../../apps/api/src/shared/circuit-breaker.ts).

## How it behaves

- **With a database** (the normal case), the open breaker is kept in the table `dependency_breakers`. Every API copy on that database stops calling the model, not just the copy that got the error.
- **It closes by itself after 1 hour** (`QUOTA_BREAKER_SHARED_MS`), on the database's clock. Each copy then tries the model again. If the quota is still exhausted, the first call opens the breaker again for another hour.
- **A restart does not close it.** The row is in the database, and every copy obeys it until it closes.
- **Without a database** (or in tests that use a trace file), the breaker lives only in that process's memory. It stays open until that process restarts.

The 1-hour value is a default that is waiting for an owner decision.

## 1. Is a quota breaker open?

Any one of these tells you:

- **The log at the moment it opened:** an error with `errorClass: "model_quota_exhausted"` and the message "model provider quota exhausted; online mode off for this model until reset". Only the copy that got the provider's error logs this.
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
