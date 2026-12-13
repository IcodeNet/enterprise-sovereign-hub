# E04 inventory: today's action and authority rules

Date: 13 December 2026. Branch `e04/policy-inventory`, based on `industrialisation/eunomia` at commit `aa8294b` ("docs(eunomia): E01 extraction audit and plan, with a boundary check", [PR #52](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/52)). Issue: [#5](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/5), "Policy engine and Policy Studio" (E04 is its number in the plan, [05-implementation-plan.md](05-implementation-plan.md)).

This is the first, documentation-and-tests step of E04. It lists every rule that decides whether something may happen today, says where it lives, and pins today's behaviour with tests. **It changes no rule.** Everything was read from the source and checked with free, offline tests; no model was called.

Scope is routine hardening only: an inventory, deny by default, and tests on the existing rules. Decisions that change with risk or evidence, rules learned or suggested from data, and any scoring that weighs evidence to choose a decision are out of scope and are not proposed here.

## Words used here

- **Intent**: what the assistant decided a customer's message is asking for, such as `balance` (show my balance) or `advice` (tell me what to do). The list is the `Intent` type in `apps/api/src/agent/intent-classifier.ts`.
- **Rule set**: one table of rules, such as the intent policy below.
- **Deny by default**: anything no rule mentions is refused. The opposite, allow by default, lets through anything nobody thought to forbid.
- **Code or data**: whether a rule is written in a TypeScript file (changing it needs a code change and a release) or in a JSON file the program reads (changing it needs only the file).
- **Fail closed**: when something is missing or broken, the answer is "no", never a guess.
- **Reviewer**: a signed-in member of staff with the `reviewer` role, who approves or rejects actions that need a person's sign-off.
- **Domain pack**: the JSON file for one kind of business (`domains/savings/pack.json`, `domains/councils/pack.json`) that says which intents and tools that kind of business offers.
- **Deterministic replay**: given the same input and the same rule-set version, getting the same decision again, so a past decision can be checked later.

## 1. The rule sets today

There are six rule sets. Each row of the tests in section 3 matches one row of these tables.

| # | Rule set | Where | Code or data | What checks it today |
|---|----------|-------|--------------|----------------------|
| R1 | Intent policy: may this kind of request go ahead, and does it need a reviewer? | `apps/api/src/agent/action-policy.ts` (`RULES`, `evaluateIntentPolicy`) | Code | The TypeScript compiler (every intent must have a rule); unit tests |
| R2 | Tool authority: may this intent run this tool? | `apps/api/src/agent/tool-authority-policy.ts` (`TOOL_AUTHORITY_RULES`, `evaluateToolAuthority`) | Code | Compiler; the registry is frozen, so it cannot be widened while running (tested) |
| R3 | Role rules: which role may decide an approval, change a challenge's status, or confirm a change to an account; who sees whose records | `apps/api/src/auth/permissions.ts` (`ACTION_ROLES`, `mayPerform`, `canSeeRecord`, `listScope`) | Code | Compiler; `route-role-matrix.test.ts` checks every route's role against a table |
| R4 | Sign-in rule: every route needs a sign-in check unless listed as open, with a reason | `apps/api/src/auth/open-routes.ts` (`OPEN_ROUTES`, `guardRouteSignIn`) | Code | The server refuses to start if a route has neither; `route-auth-inventory.test.ts` |
| R5 | Domain rules: which intents, record tools and write tools a domain offers, and where an intent outside it goes | `domains/<domain>/pack.json` (`intents`, `fallbackIntent`, `records`, `writes`), applied by `intentInDomain` in `apps/api/src/domain/domain-pack.ts`, `recordTools` in `domain/records.ts` and `writeSpecs` in `domain/writes.ts` | Data | Partly: the safety floor (`domainFloor`) and the record and write specifications (`recordSpecErrors`, `writeSpecErrors`, run from `platform/tool-bindings.ts`) are checked; the `intents` list is not |
| R6 | Approval rules: what happens once a reviewer decides | `apps/api/src/approval/service.ts` and `approval/executors.ts` | Code | The server refuses to start if an action the policy sends to a reviewer has no executor (`assertExecutorsCover`); unit tests |

### R1: intent policy

| Intent | Decision | Risk tier | Action class | Reviewer needed | Approval action |
|--------|----------|-----------|--------------|-----------------|-----------------|
| `about` | allow | low | read | no | none |
| `advice` | **deny** (the safety floor: no personal recommendation) | high | advice | no | none |
| `balance` | allow | low | read | no | none |
| `coverage` | allow | low | read | no | none |
| `products` | allow | low | read | no | none |
| `record` | allow | low | read | no | none |
| `write` | allow (the customer still confirms on a card) | medium | sensitive | no | none |
| `faq` | allow | low | read | no | none |
| `portfolio` | allow, after consent and a reviewer | medium | advice | **yes** | `portfolio_spread` |
| `simulation` | allow, after a reviewer | high | sensitive | **yes** | `run_projection_simulation` |
| `unknown` | **deny** | high | sensitive | no | none |
| anything else | **deny**: "intent is outside the policy matrix" | high | sensitive | no | none |

*Risk tier* and *action class* are labels recorded on the trace and the audit log; today they do not change the decision. The last row is deny by default.

### R2: tool authority

| Tool | Action it stands for | Intents that may run it |
|------|----------------------|-------------------------|
| `getAccountDetails` | read the customer's balances | `balance` |
| `getInterestHistory` | read the customer's interest history | `balance` |
| `getAccessTimeline` | read when the customer's money becomes available | `balance` |
| `getFscsCoverage` | read the customer's deposit protection (the Financial Services Compensation Scheme) | `coverage` |
| `getAvailableProducts` | read the product list | `products` |
| `compareProducts` | compare products, and the customer's own holdings | `products` |
| `searchFaq` | search the help articles | `faq` |
| `getPortfolioOptimisation` | work out an illustrative spread | `portfolio` |
| any other tool | **refused**: "not in the authority registry" | none |

A tool asked for by the wrong intent is refused. No tool asks for a reviewer at this layer, `getPortfolioOptimisation` included: the reviewer step for a portfolio is R1's.

### R3 and R4: roles and sign-in

| Action | Customer | Reviewer | Refusal wording |
|--------|----------|----------|-----------------|
| `approval.decide` | no | yes | "reviewer role required" |
| `challenge.setStatus` (a challenge is a customer's dispute of a reply) | no | yes | "reviewer role required" |
| `write.confirm` | yes | no | "only the customer can confirm their own request" |
| Seeing a record (`canSeeRecord`) | own only | everyone's | refused by the route that reads it |

R4 lists five open routes (health and readiness checks, the pre-sign-in settings, and two webhooks that check a signature instead). Every other route must have a sign-in check, or the server does not start.

### R5: domain packs

| Domain | Intents | Outside the pack goes to | Record tools | Write tools |
|--------|---------|--------------------------|--------------|-------------|
| savings | about, advice, balance, coverage, products, faq, simulation, portfolio, goal, write, unknown | `unknown` (so R1 denies it) | none | `giveNotice` |
| councils | about, advice, faq, record, write, unknown | `faq` | `getCouncilTaxBalance`, `getBinDay` | `reportMissedBin` |

A record or write tool also needs the platform to bind it to its own system (`clients/<id>/tools.json`). An unbound record tool fails closed: the turn ends with "tool unavailable", never a guess.

### R6: approvals

- Only a pending request is decided; a decision stands once made. A request past its expiry time becomes `expired` when someone tries to decide it.
- An approved action runs its executor. With no executor, or if the executor fails, it ends `failed` and is never reported as run. `run_projection_simulation` has no real tool yet, so it always ends `failed` on purpose.
- If R1 asks for a reviewer without naming the approval action, the turn stops with `policy_misconfiguration` (a server error), never runs.

## 2. Deny by default: what happens to an action no rule covers

| Layer | Uncovered action | Today | Verdict |
|-------|------------------|-------|---------|
| R1 intent policy | an intent with no rule | refused, high risk | deny by default |
| R2 tool authority | a tool with no rule | refused for every intent | deny by default |
| R5 domain | an intent the pack does not list | sent to the pack's fallback, else to `unknown`, which R1 refuses | deny by default (councils answer from the FAQ instead) |
| R6 approvals | an approval action with no executor | the server will not start; a stored one ends `failed` | deny by default |
| R4 sign-in | a route with no sign-in check | the server will not start | deny by default |
| R3 roles | an action name not in `ACTION_ROLES` | refused, but by a crash (a `TypeError`, so a 500 server error), not a 403 with a reason | **refused, not cleanly** (gap G2) |
| R3 roles | a signed-in route that calls no role check | **allowed** for both customer and reviewer | **allow by default while running**; caught only by `route-role-matrix.test.ts` before merge (gap G2) |

No layer allows an uncovered tool or intent. The one allow-by-default is R3: a new signed-in route with no role check lets in every signed-in role, and only a test, not the running server, notices.

## 3. Tests added in this PR

All run offline, with no database, in `pnpm --filter @eunomia/api test`.

| File | What it pins | Tests |
|------|--------------|------:|
| `apps/api/src/agent/action-policy.inventory.test.ts` | R1: every intent's full decision and reason, the reviewer actions, and an uncovered intent refused | 13 |
| `apps/api/src/agent/tool-authority-policy.inventory.test.ts` | R2: the exact registry, every tool against every intent, and an uncovered tool refused | 10 |
| `apps/api/src/auth/permissions.inventory.test.ts` | R3: every action against both roles, record visibility, and an uncovered action (today: a `TypeError`, flagged) | 6 |
| `apps/api/src/domain/domain-pack.inventory.test.ts` | R5: every intent in both packs, their record and write tools, the unchecked `goal` entry, and that every rerouted intent ends denied or as FAQ | 5 |

**Mutation check** (does a test fail when the rule changes?): two rules were changed by hand, the tests run, and the files restored from a copy. Making an uncovered intent allowed in `action-policy.ts` failed the R1 deny-by-default test. Letting `coverage` run `getInterestHistory` in `tool-authority-policy.ts` failed two R2 tests.

## 4. Gaps

### Behaviour

- **G1. Some decisions sit outside the rule sets.** Record and write tools (R5) are not in the tool authority registry (R2); they are governed by the pack and the platform's bindings instead. Savings goal commands and hand-offs to a person write a fixed "allow" policy summary in `routes/chat-turn.ts` rather than asking R1. None of these lets something unsafe through today, but the rules are in three places.
- **G2. Role rules are not deny by default** (section 2): an unknown action crashes instead of answering 403, and a route with no role check admits every signed-in role.
- **G3. Two places say whether a portfolio needs a reviewer.** R1 says yes, R2 says no; R1 wins today because it runs first. A refusal from R2 also says "reviewer needed", which means nothing on a refusal.
- **G4. A pack's intent list is not checked.** The savings pack lists `goal`, which is not an intent the policy knows. Harmless today; a typo in a pack would be just as silent.

### Against the routine list in issue #5

| Item | Today |
|------|-------|
| Schema validation (a check that a rule file has the right shape when it loads) | None for R1 to R3 beyond the compiler. Packs (R5) are read with no shape check except the floor and record and write specifications. |
| Version numbers on rule sets | None on R1, R2, R3 or R5. The deposit protection rule (`domains/savings/protection-rule.json`, `schemeVersion`) and the audit strictness policy (`policy-audit/strict-policy.ts`, `version`) are the only versioned rules. The policy audit record does not say which rule-set version decided. |
| Reviewer sign-off to change a rule | Only ordinary pull-request review. There is no `CODEOWNERS` file (a GitHub file naming who must approve changes to given paths). |
| Rollback | Only reverting the commit and releasing again. |
| Deterministic replay | R1 and R2 are pure functions of the intent and tool, so the same input gives the same answer; but with no version on the audit record, a past decision cannot be tied to the rules that made it. |
| Read-only Policy Studio page | None. The web app shows nothing of these rules. |

## 5. Next small PRs

1. **Role rules deny by default (G2).** `mayPerform` and `allowedOrRefused` refuse an unknown action with 403 and a reason instead of crashing; the role-matrix test's "signed-in" category is checked against an explicit list. Updates the R3 test that pins today's `TypeError`.
2. **Version and fingerprint each rule set.** A version string and a short fingerprint (a hash of the rule table, so any edit shows as a new version) for R1, R2, R3 and R5, recorded in `trace/versions.ts` and on the policy audit record. Enables replay.
3. **Check pack shape at start-up (G4).** Validate `intents` and `fallbackIntent` against the known intents when the server starts, as the floor already is; fix or remove `goal`.
4. **One reviewer source and a `CODEOWNERS` entry (G3).** Drop the unused reviewer flag from R2 or check it agrees with R1, and require an owner's review on the rule files.
5. **Read-only Policy Studio page.** A reviewer-only page listing R1 to R5 with their versions, read from the same tables; no editing.

Each is one focused change with its tests, and none changes how an allowed or denied request is decided except G2's crash becoming a clean refusal.
