# An approval stuck in "executing"

For whoever runs the API servers. It explains one state an approval can be left in, how to find it and what to check.

## What "executing" means

When a reviewer approves a request, the API runs the approved action (for example `portfolio_spread`, which sketches how a customer's savings could be spread). Several API servers can share one PostgreSQL database, so the action is run in three steps, each a conditional write (a write that applies only if the request is still in the status it was read in), in [`apps/api/src/approval/service.ts`](../../apps/api/src/approval/service.ts), `executeOnce`:

1. **Claim.** The server changes the status from `approved` to `executing` and stores the time in `executionStartedAt`. If several servers try at once, only one write applies.
2. **Run.** Only the server whose claim applied runs the action.
3. **Record.** That server changes the status from `executing` to `executed` (it ran) or `failed` (it could not run safely, so nothing was shown to the customer).

So an approved action runs at most once, however many servers there are.

## When it gets stuck

If the server stops between step 1 and step 3 (it crashed or was stopped, or the database could not be reached when it tried to record the result), the request stays `executing`. **It is never run again by itself**: the action may or may not have run, and running it again could do it twice. When the database write in step 3 fails, the server logs the error "approved action's result could not be recorded; it stays executing and is not run again", with the approval id.

What people see meanwhile:

- **The customer's chat** keeps waiting for the outcome, as it does for an approved request that has not run yet.
- **The reviewer queue** on `/admin` no longer lists the request (it lists only requests waiting for a decision). A reviewer who decides it again is told it had already been decided and "stands as executing", with what that means.

A normal run takes moments. A request still `executing` several minutes after `executionStartedAt` is stuck.

## How to find one

With a database (`EUNOMIA_DATABASE_URL`), in `psql`. This lists every request claimed more than 10 minutes ago and not finished, oldest first:

```sql
select approval_id,
       customer_id,
       record->>'actionType'         as action,
       record->>'executionStartedAt' as claimed_at
from approvals
where status = 'executing'
  and (record->>'executionStartedAt')::timestamptz < now() - interval '10 minutes'
order by claimed_at;
```

Without a database, approvals are in the record file (`EUNOMIA_APPROVAL_STORE_PATH`, by default under `apps/api/data/`): look for records with `"status": "executing"`.

## What to do

1. Look at the API server's log around `claimed_at` for that approval id, to see whether the action ran.
2. Tell the customer what happened through the usual support channel; ask them to make the request again if it did not run.
3. Leave the record as it is. Changing its status by hand is not supported here: there is no audit log of staff actions yet ([doc 23](../industrialisation/23-e09-admin-portal-inventory.md), section 3, item 8), so a hand-made change would leave no trace of who made it.

Nothing finds stuck requests by itself yet: no alert or staff-page list. Adding one is a possible follow-up.
