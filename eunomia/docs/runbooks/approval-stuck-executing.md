# An approval stuck in "executing"

For whoever runs the API servers. It explains one state an approval can be left in, how to find it and what to check.

## What "executing" means

When a reviewer approves a request, the API runs the approved action (for example `portfolio_spread`, which sketches how a customer's savings could be spread). Several API servers can share one PostgreSQL database, so the action is run in the four steps below, in which the claim and the record are each a conditional write (a write that applies only if the request is still in the status it was read in), in [`apps/api/src/approval/service.ts`](../../apps/api/src/approval/service.ts), `executeOnce`:

1. **Claim.** The server changes the status from `approved` to `executing` and stores the time in `executionStartedAt` and a random claim id in `executionClaimId`. If several servers try at once, only one write applies.
2. **Run.** Only the server whose claim applied runs the action.
3. **Record.** That server changes the status from `executing` to `executed` (it ran) or `failed` (it could not run safely, so nothing was shown to the customer). This write applies only while the request still holds that server's own claim id, so no server can record the result of a run it did not claim.
4. **Log.** Once the result is recorded, the server logs "approved action's result recorded" at the `info` level, with the approval id, the action type and the outcome (`executed` or `failed`). The line carries nothing from the customer's request.

So an approved action runs at most once, however many servers there are.

## When it gets stuck

If the server stops between step 1 and step 3 (it crashed or was stopped, or the database could not be reached when it tried to record the result), the request stays `executing`. **It is never run again by itself**: the action may or may not have run, and running it again could do it twice. When the database write in step 3 fails, the server logs the error "approved action's result could not be recorded; it stays executing and is not run again", with the approval id. If the write did not apply because the request no longer held the server's claim, it logs the error "approved action's result was not recorded: the request no longer holds this server's claim".

What people see meanwhile:

- **The customer's chat** keeps waiting for the outcome, as it does for an approved request that has not run yet.
- **The reviewer queue** on `/admin` no longer lists the request (it lists only requests waiting for a decision). A reviewer who decides it again is told it had already been decided and "stands as executing", with what that means.

A normal run takes moments. A request still `executing` several minutes after `executionStartedAt` is stuck.

## How to find one

Every API server checks by itself: at start, and then every 5 minutes, it counts the requests that have been `executing` for more than 10 minutes (and any `executing` request with no claim time, which is older still) and, when there are any, logs the warning "approvals stuck in executing: …" with the count (`stuckExecuting`). It only counts: it changes nothing and runs nothing ([`apps/api/src/approval/stuck-executing.ts`](../../apps/api/src/approval/stuck-executing.ts)). Point your log alerts at that warning. To list the requests themselves:

With a database (`EUNOMIA_DATABASE_URL`), in `psql`. This lists the same requests the warning counts: every request claimed more than 10 minutes ago and not finished, oldest first, and every `executing` request with no claim time at all (claimed by a server running a version from before the `executionStartedAt` field was added; those come last, with `claimed_at` empty):

```sql
select approval_id,
       customer_id,
       record->>'actionType'         as action,
       record->>'executionStartedAt' as claimed_at,
       record->>'decidedAt'          as decided_at
from approvals
where status = 'executing'
  and (record->>'executionStartedAt' is null
       or (record->>'executionStartedAt')::timestamptz < now() - interval '10 minutes')
order by claimed_at nulls last;
```

The count reads a small index of the `executing` requests only (`approvals_executing`), so it does not scan the whole table.

Without a database, approvals are in the record file (`EUNOMIA_APPROVAL_STORE_PATH`, by default under `apps/api/data/`): look for records with `"status": "executing"`, including any with no `executionStartedAt`.

## What to do

1. Look at the API server's log around `claimed_at` for that approval id (when `claimed_at` is empty, around `decided_at`, the time it was approved). One of four things:
   - a line "approved action's result recorded" for it means the result was saved after all, so read the request again: it is no longer stuck;
   - the error "approved action's result could not be recorded" means the action ran, or failed, but its result was not saved: its `outcome` field says which;
   - the error "approved action's result was not recorded: the request no longer holds this server's claim" also means the action ran, or failed (its `outcome` field says which), but the result was not saved, because the stored request had been changed after this server claimed it. Read the request again to see how it stands now;
   - no line at all means the server stopped before the run finished, so nobody can tell whether the action ran.
2. Tell the customer what happened through the usual support channel:
   - **it ran**: say the approved request was carried out, and that the chat did not show the result because of a fault on our side;
   - **it did not run**: say the request was approved but not carried out, and ask them to make it again;
   - **unknown** (no log line): say the request was approved, but a fault on our side means we cannot confirm whether it was carried out. Ask them not to make it again until support has checked the result where the action leaves one (for today's actions, which only read data and show a sketch, making it again is harmless), and give them a case reference so the answer can follow.
3. Leave the record as it is. Changing its status by hand is not supported here: there is no audit log of staff actions yet ([doc 23](../industrialisation/23-e09-admin-portal-inventory.md), section 3, item 8), so a hand-made change would leave no trace of who made it.

The staff page does not list stuck requests yet; the warning above is the alert.

## A note on "failed"

When the action itself throws an error, the request is recorded as `failed` with "not executed: …", even if the action ran part of the way before the error. With today's actions this does no harm: they only read data and show a sketch, so a half-run leaves nothing behind. An action that changes something would need its own way to say how far it got before this status could be trusted.
