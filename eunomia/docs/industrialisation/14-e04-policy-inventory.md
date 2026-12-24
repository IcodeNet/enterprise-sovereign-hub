# E04 inventory: today's action and authority rules

Date: 13 December 2026. Branch `e04/policy-inventory`, based on `industrialisation/eunomia` at commit `aa8294b` ("docs(eunomia): E01 extraction audit and plan, with a boundary check", [PR #52](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/52)).

Checked again on 14 December 2026, after merging `industrialisation/eunomia` at commit [`eb316dd`](https://github.com/IcodeNet/enterprise-sovereign-hub/commit/eb316dd) ("goals follow-ups", #91). That brought partner keys and partner-scoped conversations ("E03", [#48](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/48)), customers granted per partner ([#58](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/58)), write cards that belong to the partner that showed them ([#62](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/62)), goals behind a feature hook ([#83](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/83), [#87](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/87)), a time limit per tool call ([#84](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/84)) and strict tool inputs ([#90](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/90)). Every row below was read again against that code; R7, R8 and section 2 changed, and the R7 and R8 tests were updated to match. Issue: [#5](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/5), "Policy engine and Policy Studio" (E04 is its number in the plan, [05-implementation-plan.md](05-implementation-plan.md)).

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
- **Platform key**: a secret a business gives another of its systems (a partner system) so it can call the public API (`/public/v1`). Each key has a **scope**, `runtime` or `config`, naming which routes it may call, and belongs to one **partner** (the organisation whose server holds it, such as `brookfield-council`).
- **Write card**: the card that offers a change to a customer's account (giving notice, reporting a missed bin) and is sent only when the customer presses Confirm.
- **Status codes** (the number an HTTP answer starts with): 200 done; 401 not signed in (no credentials, or ones that are unknown, revoked or expired); 403 forbidden (signed in, but not allowed to do this); 404 not found (here: the route does not exist); 429 too many requests (over a rate limit); 500 server error (something broke); 503 unavailable (a service it depends on cannot answer right now).

## 1. The rule sets today

There are nine rule sets. Each row of the tests in section 3 matches one row of these tables.

| # | Rule set | Where | Code or data | What checks it today |
|---|----------|-------|--------------|----------------------|
| R1 | Intent policy: may this kind of request go ahead, and does it need a reviewer? | `apps/api/src/agent/action-policy.ts` (`RULES`, `evaluateIntentPolicy`) | Code | The TypeScript compiler (every intent must have a rule); unit tests |
| R2 | Tool authority: may this intent run this tool? | `apps/api/src/agent/tool-authority-policy.ts` (`TOOL_AUTHORITY_RULES`, `evaluateToolAuthority`) | Code | Compiler; the registry is frozen, so it cannot be widened while running (tested) |
| R3 | Role rules: which role may decide an approval, change a challenge's status, or confirm a change to an account; who sees whose records | `apps/api/src/auth/permissions.ts` (`ACTION_ROLES`, `mayPerform`, `canSeeRecord`, `listScope`) | Code | Compiler; the server refuses to start if a signed-in route has neither a role check nor a reason in `ANY_SIGNED_IN_ROUTES` (`auth/role-routes.ts`, since the G2 fix); `route-role-matrix.test.ts` checks every route's role against a table |
| R4 | Sign-in rule: every route needs a sign-in check unless listed as open, with a reason | `apps/api/src/auth/open-routes.ts` (`OPEN_ROUTES`, `guardRouteSignIn`) | Code | The server refuses to start if a route has neither; `route-auth-inventory.test.ts` |
| R5 | Domain rules: which intents, record tools, write tools and platform data reads a domain offers, whether savings goals are on, and where an intent outside it goes | `domains/<domain>/pack.json` (`intents`, `fallbackIntent`, `records`, `writes`, `dataReads`, `features.goals`), applied by `intentInDomain` in `apps/api/src/domain/domain-pack.ts`, `recordTools` in `domain/records.ts` and `writeSpecs` in `domain/writes.ts` | Data | Partly: the safety floor (`domainFloor`) and the record and write specifications (`recordSpecErrors`, `writeSpecErrors`, run from `platform/tool-bindings.ts`) are checked; since gap G4 was closed (section 4), the whole pack's shape is checked as it loads (`pack-shape.ts`): known intents only, a fallback the pack lists, known feature switches and fields, well-formed data reads |
| R6 | Approval rules: what happens once a reviewer decides | `apps/api/src/approval/service.ts` and `approval/executors.ts` | Code | The server refuses to start if an action the policy sends to a reviewer has no executor (`assertExecutorsCover`); unit tests |
| R7 | Confirmation-card rules: who may confirm a change to an account (and through which channel), for how long, and what the platform's answer can end as | `apps/api/src/writes/service.ts` (`WriteService.confirm`, `WriteService.view`, `WriteCaller`, `reaches`, `OFFER_TTL_MS`, `STALE_SENDING_MS`, `RETRY_WINDOW_MS`) | Code | Unit and route tests (`writes/*.test.ts`) |
| R8 | Platform-key rules: which key may call which public API route, how often, and which partner's conversations and customers it reaches | `apps/api/src/platform/authenticate.ts` (`platformAuthenticator`), `platform/keys.ts` (`keyIsLive`, `partnerId`), `platform/customer-grants.ts` (`CustomerGrantStore.allows`), `routes/public-api.ts` (`partnerOf`, `mayActFor`, `ownConversation`), the limit `EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE` in `server.ts` (600 a minute when unset) | Code, plus one setting and the operator's grants (`platform-key grant-customer`) | Unit tests (`platform/keys.test.ts`); `shared/tenant-isolation-partner-keys.test.ts` |
| R9 | Developer-tools switch: whether the developer routes exist at all | `apps/api/src/shared/dev-tools.ts` (`devToolsEnabled`), set by the `devTools` option or `EUNOMIA_DEV_TOOLS` | Code, plus one setting | `route-role-matrix.test.ts` (every developer route answers 404 when off) |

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
| `policy.view` (read today's rules in the Policy Studio; also checked by the Settings panel and the partner and key list, [doc 23](23-e09-admin-portal-inventory.md) section 3, items 3 and 4) | no | yes | "reviewer role required" |
| `write.confirm` | yes | no | "only the customer can confirm their own request" |
| Seeing a record (`canSeeRecord`) | own only | everyone's | refused by the route that reads it |

A refused role gets 403 with the wording above.

R4 lists five open routes (health and readiness checks, the pre-sign-in settings, and two webhooks that check a signature instead). Every other route must have a sign-in check, or the server does not start.

### R5: domain packs

| Domain | Intents | Outside the pack goes to | Record tools | Write tools |
|--------|---------|--------------------------|--------------|-------------|
| savings | about, advice, balance, coverage, products, faq, simulation, portfolio, write, unknown | `unknown` (so R1 denies it) | none | `giveNotice` |
| councils | about, advice, faq, record, write, unknown | `faq` | `getCouncilTaxBalance`, `getBinDay` | `reportMissedBin` |

| Domain | Savings goals (`features.goals`) | Platform data reads (`dataReads`) |
|--------|----------------------------------|-----------------------------------|
| savings | on: the goal card, suggestions and commands | `listAccounts`, `listProducts` (both or neither) |
| councils | off | `listRecentCollections` (for the missed-bin card) |

`features.goals` is a gate: with it off, no goal card, suggestion or command is offered in that domain. Since [#83](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/83) and [#87](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/87) the goal code sits behind a feature hook (`domain/goals-feature.ts`, `goalsFeatureFor`); a pack with goals on and no goals feature registered fails loudly (it throws) instead of quietly dropping the goal. `dataReads` names what a platform's own system may send in place of the sample data.

A record or write tool also needs the platform to bind it to its own system (`clients/<id>/tools.json`). An unbound record tool fails closed: the turn ends with "tool unavailable", never a guess.

### R6: approvals

- Only a pending request is decided; a decision stands once made. A request past its expiry time becomes `expired` when someone tries to decide it.
- An approved action runs its executor. With no executor, or if the executor fails, it ends `failed` and is never reported as run. `run_projection_simulation` has no real tool yet, so it always ends `failed` on purpose.
- If R1 asks for a reviewer without naming the approval action, the turn stops with `policy_misconfiguration` (a server error), never runs.

### R7: confirmation cards

A change to an account (giving notice on a savings account, reporting a missed bin) is offered as a card and sent only when the customer presses Confirm. No reviewer is involved (owner decision, 27 November 2026): it is the customer's own account and the press is their consent.

- Only the customer the card was offered to can confirm it; anyone else gets "not found", and nothing is sent. (R3's `write.confirm` already refuses a reviewer with 403.)
- A card shown through the public API belongs to the partner whose conversation showed it (`partnerId` on the write record, [#62](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/62)). Only that partner's keys can look it up or confirm it; another partner's key gets "not found" (404) and nothing is sent, even for a customer granted to both partners. A card shown in the customer's own web chat has no partner, so no partner's key reaches it. The signed-in customer, in web chat, reaches every card of their own, whichever channel showed it: they are the customer. Every `confirm` and `view` now names its caller (`by`: a partner, or the signed-in customer).
- A card can be confirmed for 15 minutes. After that it is `expired` and nothing is sent.
- Only an account the card offered, and a part of the balance within the bank's limits, can be confirmed.
- The platform's answer ends the change `done` or `refused`. No answer, or one the service cannot read, is `unconfirmed`, never `done`. A send with no answer after 30 seconds reads as unconfirmed.
- An unconfirmed change may be sent again for 24 hours, only as it was (same account, same amount) and with the same key, so the platform makes the change once however often it is asked.

### R8: platform keys

Every public API route needs a key; R4's sign-in guard counts this check as a sign-in.

| Key | On a `runtime` route | On a `config` route |
|-----|----------------------|---------------------|
| none, unknown, revoked or expired | 401 | 401 |
| `runtime` key | allowed | 403 |
| `config` key | 403 | allowed |
| any live key over its limit (600 a minute by default) | 429, with how long to wait | 429 |
| the key store cannot answer | 503, never let through | 503 |

Today all seven public API routes need a `runtime` key; no route asks for `config` yet.

A key belongs to one partner, and a request it lets through carries that partner (`request.platformKey.partnerId`). On top of the key check, the public API (`routes/public-api.ts`) applies three partner rules, each answering 404 ("not found") so the caller learns nothing about what belongs to someone else (403 on this API only ever means the wrong scope):

| Request | Answer |
|---------|--------|
| names a customer not granted to the key's partner (start a conversation, confirm or look up a write card) | 404 "No customer with that id." / "No write with that id for that customer." Deny by default: a partner has no customers until the operator grants them ([#58](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/58)) |
| names another partner's conversation, or one whose customer's grant has since been revoked | 404 "No conversation with that id." ([#48](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/48)) |
| names a write card another partner's conversation showed, or one shown in web chat | 404, as in R7 ([#62](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/62)) |
| reuses a conversation id another partner already used | 409, with nothing of theirs returned |

Every public route also answers 503 ("try again shortly") while the server has lost its "API server running" lock (`shared/postgres-api-presence.ts`), so the operator's `platform-key move-legacy` never runs under a server still serving. Keys made before partners existed belong to the partner `legacy`.

### R9: developer tools

20 routes exist only while developer tools are switched on: 19 under `/v1/dev/` (question sets, test customer records, experiments, labels and similar) and `GET /v1/models`. They check sign-in (R4) but no role, so a signed-in customer can use them while they are on. The switch: `EUNOMIA_DEV_TOOLS=on` or `off` decides; any other value is ignored, and then they are on everywhere except when `NODE_ENV` is `production`. Switched off, the routes do not exist (404). The list is the "developer tool" rows of `ROLE_MATRIX` in `apps/api/src/auth/route-role-matrix.test.ts`. Two signed-in routes are also served only while the switch is on, because they feed the developer view's observability pane: `GET /v1/traces/:traceId` (the record of one turn) and `GET /v1/realtime/stream` (live events). They do check whose records they show, and are marked `devToolsOnly` in `ANY_SIGNED_IN_ROUTES`. Four more developer routes check a role: the Policy Studio's `GET /v1/dev/policy` (reviewers only, action `policy.view`; see "Policy Studio" at the end), the Settings panel's `GET /v1/dev/settings` (reviewers only, reusing the action `policy.view`, added 16 December 2026 by [doc 23](23-e09-admin-portal-inventory.md), section 3, item 3), the partner and key list's `GET /v1/dev/partners` (reviewers only, reusing `policy.view`, added 23 December 2026 by doc 23, section 3, item 4) and the reviewer queue's `GET /v1/dev/review-queue` (reviewers only, reusing `approval.decide`, added 23 December 2026 by doc 23, section 3, item 5), all reviewers only and served with developer tools on or off, for the staff page `/admin` (doc 23, section 3, items 5 and 9).

## 2. Deny by default: what happens to an action no rule covers

| Layer | Uncovered action | Today | Verdict |
|-------|------------------|-------|---------|
| R1 intent policy | an intent with no rule | refused, high risk | deny by default |
| R2 tool authority | a tool with no rule | refused for every intent | deny by default |
| R5 domain | an intent the pack does not list | sent to the pack's fallback, else to `unknown`, which R1 refuses | deny by default (councils answer from the FAQ instead) |
| R6 approvals | an approval action with no executor | the server will not start; a stored one ends `failed` | deny by default |
| R4 sign-in | a route with no sign-in check | the server will not start | deny by default |
| R3 roles | an action name not in `ACTION_ROLES` | the compiler refuses typed code that names one. A caller that gets past the types (a cast, or plain JavaScript) is refused: 403 `{ "error": "no role may perform this action" }`, the same shape as other role refusals. Before the G2 fix the lookup threw a `TypeError` (a 500). Since issue #93 a route step naming one (`roleCheck`) stops the server at start-up with a plain message, so no route can answer 403 to everyone unseen | deny by default (gap G2, closed) |
| R7 cards | a confirmation from someone other than the card's customer | "not found", nothing sent | deny by default |
| R8 platform keys | a key whose scope the route does not name | 403 | deny by default |
| R8 platform keys | a customer no grant names for the key's partner; another partner's conversation or write card | 404, nothing stored, nothing sent | deny by default |
| R9 developer tools | the switch unset in production | the routes do not exist | off by default in production; **on by default everywhere else**, with no role check (gap G5) |
| R3 roles | a signed-in route that calls no role check | the server will not start unless the route is listed in `ANY_SIGNED_IN_ROUTES` with the reason any signed-in person may use it. Before the G2 fix it was allowed for both roles and only `route-role-matrix.test.ts` noticed, before merge | deny by default (gap G2, closed) |

No layer allows an uncovered tool, intent, key scope, partner's customer or card. The one allow-by-default this inventory found, R3 (a new signed-in route with no role check let in every signed-in role, and only a test noticed), is closed by the G2 fix: the server now refuses to start. R9's developer routes still check no role, but are listed in `ANY_SIGNED_IN_ROUTES` with that reason and exist only while the switch is on.

## 3. Tests added in this PR

All run offline, with no database, in `pnpm --filter @eunomia/api test`.

| File | What it pins | Tests |
|------|--------------|------:|
| `apps/api/src/agent/action-policy.inventory.test.ts` | R1: every intent's full decision and reason, the reviewer actions, and an uncovered intent refused | 13 |
| `apps/api/src/agent/tool-authority-policy.inventory.test.ts` | R2: the exact registry, every tool against every intent, and an uncovered tool refused | 10 |
| `apps/api/src/auth/permissions.inventory.test.ts` | R3: every action against both roles, record visibility, and an uncovered action (first a `TypeError`, flagged; since the G2 fix, refused cleanly, also in a handler; since issue #93, a route step naming one stops the start) | 8 |
| `apps/api/src/domain/domain-pack.inventory.test.ts` | R5: every intent in both packs, their record and write tools, the goals switch and data reads, that every pack lists only known intents (G4, closed), and that every rerouted intent ends denied or as FAQ | 6 |
| `apps/api/src/writes/service.inventory.test.ts` | R7: the three time limits, another customer refused, a card reaching only its own partner (or the signed-in customer), an expired card not sent, and done, refused or unconfirmed | 5 |
| `apps/api/src/platform/authenticate.inventory.test.ts` | R8: every kind of key on each scope of route, the rate limit, a key store that cannot answer, and a request let through carrying its key's partner | 4 |
| `apps/api/src/shared/dev-tools.inventory.test.ts` | R9: the switch's settings, and a developer route not served when off, even to a reviewer | 2 |

The tests that walk every intent take the list from `apps/api/src/agent/test-intents.ts`, which the compiler refuses unless it names every intent, so a new intent cannot be skipped silently.

**Mutation check** (does a test fail when the rule changes?): two rules were changed by hand, the tests run, and the files restored from a copy. Making an uncovered intent allowed in `action-policy.ts` failed the R1 deny-by-default test. Letting `coverage` run `getInterestHistory` in `tool-authority-policy.ts` failed two R2 tests. Turning off the scope check in `platform/authenticate.ts` failed the R8 table test.

After the 14 December merge, the same method on the new partner rule: making `reaches` in `writes/service.ts` ignore the card's partner (a partner caller always reaches) failed the R7 "reaches only the channel that showed it" test.

## 4. Gaps

### Behaviour

Re-checked on 14 December 2026: all five gaps were still open on the merged code, and none was closed by the merged PRs. Two have since been closed by their own PRs: G2 by [#92](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/92) and G4 by [#94](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/94) (below). The one nearby change, strict tool inputs ([#90](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/90)), is an E06 tool-gateway fix and is noted under "Schema validation" below.

- **G1. Some decisions sit outside the rule sets.** Record and write tools (R5) are not in the tool authority registry (R2); they are governed by the pack and the platform's bindings instead. Savings goal commands (now reached through the goals feature hook, [#83](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/83)) and hand-offs to a person write a fixed "allow" policy summary in `routes/chat-turn.ts` (`answerGoalCommand`, `handToPerson`) rather than asking R1. The partner rules (R8) are a fourth place: they live in the public API's routes and the write service, not in a rule table. None of these lets something unsafe through today, but the rules are in three places.
- **G2. Role rules were not deny by default while running** (section 2). **Closed** by PR [#92](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/92); see "G2 fix" below. Before it, a route with no role check admitted every signed-in role and only the hand-written `ROLE_MATRIX` test noticed, before merge; an unknown action name crashed instead of answering 403 (only reachable from untyped code). The review's four follow-up notes (issue [#93](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/93)) are done too; see "Role guard hardening after #92" below.
- **G3. Two places say whether a portfolio needs a reviewer.** R1 says yes, R2 says no; R1 wins today because it runs first. A refusal from R2 also says "reviewer needed", which means nothing on a refusal.
- **G4. A pack's intent list was not checked.** **Closed** by PR [#94](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/94) (14 December 2026). The savings pack listed `goal`, which is not an intent the policy knows, and nothing checked a pack when it loaded.
  - *What `goal` was.* Dead. No classifier returns it (it is not in the `Intent` type, so `intentInDomain`, the only reader of a pack's intents for routing, never sees it), and no policy rule covers it. The `goal` a reply carries comes from `answerGoalCommand` in `routes/chat-turn.ts`, which the goals feature reaches before any domain or policy step; `features.goals` is its switch, not the intent list. Declaring it an intent would mean editing the classifier's `Intent` type (owner review first, doc 13), for no change in behaviour. So it was removed from `domains/savings/pack.json`. The only visible change is the developer view's installation panel, whose "Intents" line no longer shows `goal`; no reply changes.
  - *Proof that replies do not change.* The offline gate (`pnpm eval:gate`) gave the same output before and after apart from log timestamps; `verifier:baseline --check`, the golden-turn tests, the savings and council suites and the third-fixture test (which builds installations in a temporary folder) pass unchanged in `pnpm test`.
  - *The check.* `apps/api/src/domain/pack-shape.ts` runs in two places. When `domainPack` reads any pack, every field the pack sets is checked; and the first thing the server does as it starts (`assertInstallationPack`, `server.ts`) is check its own installation's pack in full, required fields too (`intents`, `features.goals` and `.suggestions`, `defaults`). The split lets a unit test build a pack holding only the part it reads, while a real installation still needs a complete one. Entry points that do not go through `buildApp` get only the load-time check: the evaluation runners that call `runAgent` directly (`fscs-grounding-runner.ts` and the other `packages/evals` suites), the Scenario Player's question library (`dev/question-library.ts`) and the scripts (`verifier-baseline`, the scoring scripts). There a field that is set but wrong still stops the load with the same message; a pack that leaves out `intents` or `features` does not slip through either, because the code reads them directly (`pack.intents.includes` in `intentInDomain`, `pack.features.goals` and `.builtinFaq`), so the first turn fails loudly with a TypeError rather than running with the gap; a missing `defaults` fails the same way when the branding is read. Tests that boot the server against packs in a temporary folder set `EUNOMIA_DOMAINS_DIR` (read once, like `EUNOMIA_CLIENTS_DIR`; only the packs follow it). A pack with a mistake throws, so the server refuses to start with a message naming the file and each field (`domains/savings/pack.json is not a valid domain pack, so the server will not start:` then one line per field). A real mistake is anything the core would otherwise silently ignore or misread: an intent it does not know or one listed twice, a fallback the pack does not list (a question outside the pack would go to an intent the domain does not allow), a top-level field or feature switch it does not read (a misspelt `fallbackIntents` or `features.goal`), a switch of the wrong kind, a malformed or duplicated data read, records or writes in a pack whose intents never use them, and a `domain` that is not the folder's name. Allowed extensions: keys starting with `_` (notes for people) anywhere, and each domain's own names for its record tools, writes and data reads, whose inner shape is still checked where a platform binds them. A router named by the pack or by the platform's `instance.json` with no adapter is reported at start-up with its file (`installationRouterErrors`); the router service itself reads packs, so that one check runs in `server.ts` rather than in the loader. What a pack may hold is listed in [installation-extraction.md](../installation-extraction.md), "What a domain pack may contain".
  - *Tests.* `apps/api/src/domain/pack-shape.test.ts` (13 tests: the shipped packs pass, and each error above is refused with its message; a broken pack file does not load and names the file; a partial pack loads but fails the full start-up check) and `apps/api/src/domain/start-up-pack-check.test.ts` (3 tests: `buildApp` starts with the shipped savings pack read from a temporary folder, refuses a partial pack, and refuses a pack whose router has no adapter even though the platform's `instance.json` names one that has). The R5 inventory test now asserts that both packs list only known intents.
  - *Mutation check* (files restored from copies): turning off the unknown-intent check failed two tests; putting `goal` back in the savings pack failed 15 (the pack no longer loads); ignoring unknown feature switches failed two; ignoring the errors in the loader failed the broken-file test; letting a fallback outside the pack through failed the fallback test; making the start-up check partial failed the start-up test; deleting the `assertInstallationPack()` call in `buildApp` failed the partial-pack start-up test, and making `installationRouterErrors` return nothing failed the router start-up test.
- **G5. Developer tools are on unless the environment says production.** A deployment that forgets `NODE_ENV=production` serves 20 developer routes to every signed-in customer (and the trace and live-event routes, which show a customer only their own records). This is documented as intended (showcase deployments turn them on), so it is listed, not proposed for change here.

### Against the routine list in issue #5

| Item | Today |
|------|-------|
| Schema validation (a check that a rule file has the right shape when it loads) | None for R1 to R4 and R6 to R8 beyond the compiler; a key's scope and partner id are checked when it is issued (`scripts/platform-key.ts`, `parsePartnerId`). Packs (R5) are checked as they load (`domain/pack-shape.ts`, G4, closed), besides the floor and the record and write specifications. Not a rule set, but nearby: the built-in tools' inputs now refuse fields they do not name (closed in E06 by [#90](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/90); see [doc 17](17-e06-gateway-inventory.md)). |
| Version numbers on rule sets | **Partly done** (14 December 2026; see "Rule set fingerprints" below): R1, R2, R3, R5, R7 and R8 each have a fingerprint (a short code worked out from the rule table, which changes whenever the table does), shown in the Policy Studio and recorded on each turn's versions (`ruleSets`). Not yet on the policy audit record (`policy-audit/`, owner review first) or in the evaluation runs' saved settings. R4, R6 and R9 have none: R4 and R6 are not tables, R9 is a deployment setting. The deposit protection rule (`domains/savings/protection-rule.json`, `schemeVersion`) and the audit strictness policy (`policy-audit/strict-policy.ts`, `version`) keep their own version numbers. |
| Reviewer sign-off to change a rule | A `CODEOWNERS` file (`.github/CODEOWNERS`, a GitHub file naming who must review changes to given paths) names the owner for every rule-set file (except `server.ts`) and every doc 13 "owner review first" file; see "CODEOWNERS" below. GitHub requires that review only once "Require review from Code Owners" is turned on in a branch's protection rules, which is the owner's setting. |
| Rollback | Only reverting the commit and releasing again. |
| Deterministic replay | R1 and R2 are pure functions of the intent and tool, so the same input gives the same answer. Since 14 December 2026 each turn records its rule sets' fingerprints (`ruleSets`), so a traced turn can be tied to the rules that made it; the audit record still has no version, so an audited decision cannot yet (owner review first). |
| Read-only Policy Studio page | Done (PR [#96](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/96)): reviewers see today's rules, read from the code's own tables; see "Policy Studio" below. |

## 5. Next small PRs

1. **Done: role rules deny by default (G2)**, PR [#92](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/92); see "G2 fix" below. The proposal was: Today `ROLE_MATRIX` is a list in a test: it fails a PR that adds a route nobody categorised, but the running server does not know it. The extra check is a start-up guard like R4's: each signed-in route must either call a role check (an `ACTION_ROLES` action) or be listed in a new `ANY_SIGNED_IN_ROUTES` table in `auth/` with the reason any signed-in person may use it, or the server refuses to start. `ROLE_MATRIX` then reads that table instead of repeating it. Also, `mayPerform` answers false (so a 403) for an unknown action instead of crashing; this updates the R3 test that pins today's `TypeError`.
2. **Partly done: version and fingerprint each rule set** (14 December 2026); see "Rule set fingerprints" below. A short fingerprint (a hash of the rule table, so any edit shows as a new version) for R1, R2, R3, R5, R7 and R8, shown in the Policy Studio and recorded in `trace/versions.ts`. **Left for owner review:** recording them on the policy audit record (`policy-audit/`, on doc 13's "owner review first" list), and in the evaluation runs' saved settings (the config fingerprint the FSCS grounding runner keeps, also on that list). Replay against the audit record waits for the first of these.
3. **Done: check pack shape at start-up (G4)**, PR [#94](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/94) (section 4, G4): the pack's shape is checked as it loads, and `goal` was removed as dead.
4. **One reviewer source and a `CODEOWNERS` entry (G3).** Drop the unused reviewer flag from R2 or check it agrees with R1, and require an owner's review on the rule files. **`CODEOWNERS` part done** (14 December 2026); see "CODEOWNERS" below. The reviewer-flag part edits `agent/tool-authority-policy.ts`, a doc 13 "owner review first" file, so it waits for the owner.
5. **Done: read-only Policy Studio page** (14 December 2026); see "Policy Studio" below. A reviewer-only page listing today's rules, read from the same tables; no editing. Since item 2 (rule set fingerprints, below) it also shows each rule set's fingerprint.

Each is one focused change with its tests, and none changes how an allowed or denied request is decided except G2's crash becoming a clean refusal.

## G2 fix (14 December 2026)

Branch `e04/role-deny-by-default`, based on `industrialisation/eunomia` at commit `05c9570`. PR: [#92](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/92). Routine hardening only: no rule's decision changed; nothing adapts by risk or evidence. `auth/permissions.ts` is not on doc 13's "owner review first" list, and no file on that list was touched.

- **Unknown action, clean refusal.** `mayPerform` answers false for an action name `ACTION_ROLES` does not list (names every object inherits, such as `toString`, included), and a route answers 403 `{ "error": "no role may perform this action" }`, the same shape as the other role refusals.
- **Start-up guard.** `guardRouteRoles` (`apps/api/src/auth/role-routes.ts`), installed by `buildApp` beside the sign-in guard, refuses to start the server when a route a person signs in to has no role check after its sign-in check and is not in `ANY_SIGNED_IN_ROUTES` (each entry with its reason). The three role-limited routes now name their action as a route step, `roleCheck("<action>")`, instead of calling `allowedOrRefused` first thing in the handler, so the guard can see it; the check and its answers are the same. Platform-key routes are left out (their check is marked apart with `markPlatformKeyCheck`): a partner system has a key, not a role.
- **One list, not two.** `ROLE_MATRIX` now reads its signed-in and developer-tool rows from `ANY_SIGNED_IN_ROUTES`. The route count (`EXPECTED_ROUTE_COUNT`, 49) is unchanged.
- **Tests.** `permissions.inventory.test.ts` now asserts the clean refusal (it pinned the `TypeError`). `role-routes.test.ts` (10 tests) covers a fake route with no role check stopping the server (also on the server `buildApp` makes, directly and inside a plugin), the listed and role-checked cases, a role check before sign-in, a route both listed and checked, a wrapped copy of a role check, HEAD routes, platform-key routes, and the table itself. `sign-in-check.test.ts` tells a person's check from a platform key's.
- **Same behaviour for every real route.** The role matrix test, the golden-turn tests, the offline eval gate and the answer-check baseline give the same results as before.
- **Mutation check** (files copied aside, changed, tested, copied back): turning the guard off failed 7 role-routes tests; dropping the role check from the approval decision route stopped the server (7 role matrix tests failed, naming the route); putting back the old lookup failed both unknown-action tests; removing `GET /v1/profiles` from the table stopped the server (7 role matrix tests failed).

## Role guard hardening after #92 (issue #93, 14 December 2026)

Branch `e04/role-guard-hardening`, based on `industrialisation/eunomia`. Issue: [#93](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/93), the four non-blocking notes from the critical review of PR #92. Routine hardening only: every change decides whether the server starts, and no running route answers differently. No file on doc 13's "owner review first" list was touched.

1. **An unknown action stops the start.** `roleCheck("<action not in ACTION_ROLES>")` (possible only through a cast or plain JavaScript) now throws while routes are declared, with a message naming the action and saying to add it to `ACTION_ROLES` in `apps/api/src/auth/permissions.ts`. Before, the route started and answered 403 to everyone, with only the generic "request completed 403" in the log. `allowedOrRefused`, called from a handler, still refuses an unknown action with the clean 403.
2. **The platform-key mark only on the public API.** `guardRouteRoles` (`apps/api/src/auth/role-routes.ts`) refuses a route with a platform-key check (`markPlatformKeyCheck`) unless its path is `/public/v1` or under it (`PUBLIC_API_PREFIX`; `/public/v1evil` does not count). `errors/error-handler.test.ts` used the mark as an escape hatch for a test route; that route now has the bearer-token sign-in check and `roleCheck("write.confirm")`, and is called with the demo customer's token, so it is declared the way real routes are.
3. **HEAD and constraints handled exactly.** A HEAD route shares its GET's entry in `ANY_SIGNED_IN_ROUTES` only when Fastify added it itself (registered straight after the GET, with the GET's own handler and `preHandler` list); a HEAD written by hand, before or after its GET or named beside GET in one route, needs its own `HEAD <path>` entry or a role check. A listed route that declares a constraint (a host, a version) is refused: the table names a method and a path only. A role-checked route may still declare constraints.
4. **Developer-only routes proven absent.** `route-role-matrix.test.ts` now checks that `GET /v1/traces/:traceId` and `GET /v1/realtime/stream`, listed as "signed-in" but registered only while developer tools are on (`server.ts`), are missing from the route table and answer 404 to a customer and a reviewer with developer tools off, and are served with them on.

- **Tests.** `permissions.inventory.test.ts` 8 (one new; the route-level unknown-action test now goes through a handler's own check), `role-routes.test.ts` 13 (three new, and the real server built by `buildApp` refuses a platform-key check outside `/public/v1`), `route-role-matrix.test.ts` one new.
- **Same behaviour for every real route.** The real server starts with all its routes; the role matrix and route inventory tests pass with `EXPECTED_ROUTE_COUNT` still 49; the golden-turn tests and the full API suite (939 tests, with the PostgreSQL tests run against a local PostgreSQL 16) pass. The gate manifest was regenerated because three of its pinned inputs changed (`auth/permissions.ts`, `auth/role-routes.ts`, `auth/sign-in-check.ts`).
- **Mutation check** (files copied aside, changed, tested, copied back): letting `roleCheck` accept an unknown action failed the new start-up test; accepting the platform-key mark anywhere failed the new test and the `buildApp` test; matching `/public/v1` without the slash failed the new test; letting every HEAD share its GET's entry failed the hand-written HEAD test (turning the automatic-HEAD detection off failed five tests); ignoring constraints failed the constraint test; registering the traces routes, or the realtime stream alone, with developer tools off failed the new 404 test.

## Policy Studio (14 December 2026)

Branch `e04/policy-studio`, based on `industrialisation/eunomia` at commit `243125e` (#94). Item 5 of section 5. Routine only: it shows today's rules and changes none. No editing, no suggestions, no scoring, nothing that weighs evidence. No file on doc 13's "owner review first" list was changed: `action-policy.ts` and `tool-authority-policy.ts` are only read, through their exported functions (`evaluateIntentPolicy`, `getToolAuthorityRegistry`, `evaluateToolAuthority`).

- **The route.** `GET /v1/dev/policy` (`apps/api/src/routes/dev-policy.ts`; the answer itself is built in `apps/api/src/policy/policy-studio-view.ts` since item 2) answers today's rules as JSON, built at each request from the code's own tables, never copied: R1 is `evaluateIntentPolicy` for every intent (`KNOWN_INTENTS`, `domain/pack-shape.ts`) plus the deny-by-default row for an intent no rule names; R2 the tool registry and what an unlisted tool gets; R3 `ACTION_ROLES`, `canSeeRecord` and `listScope` evaluated for both roles, and `ANY_SIGNED_IN_ROUTES` with their reasons; R5 the installation's pack (intents, fallback, features, data reads, record and write tools); R7 `OFFER_TTL_MS`, `STALE_SENDING_MS`, `RETRY_WINDOW_MS`; R8 the key scopes (`KEY_SCOPES`, `platform/keys.ts`), each public API route with the scope it asks for (read from the server's own route table as routes are registered, `collectPlatformKeyRoutes`), and the per-key limit the server built its limiter with; R9 the switch's state and what decided it. R4 (sign-in) and R6 (approvals) are not tables and are not shown.
- **Who may read it.** Reviewers only: a new action `policy.view` in `ACTION_ROLES` (`auth/permissions.ts`), checked with `roleCheck("policy.view")` after the sign-in check, so the start-up role guard (G2) sees it. A customer gets 403 "reviewer role required". The route is registered only while developer tools are on (like the trace and live-stream routes), so switched off it answers 404 to everyone, reviewers included. In `ROLE_MATRIX` it is a "reviewer only" row, not a "developer tool" one (those check no role).
- **With #95 merged** (role guard hardening, issue #93): `policy.view` is in `ACTION_ROLES`, so `roleCheck("policy.view")` passes the new start-up check that refuses an unknown action; the route is a person's route under `/v1/dev`, with no platform-key check, so the new rule keeping platform-key checks under `/public/v1` does not apply; and it declares no constraint and has no hand-written HEAD route.
- **Route count.** `EXPECTED_ROUTE_COUNT` (`auth/route-auth-inventory.test.ts`) goes from 49 to 50: the one new route, protected by sign-in and a role check, counted with developer tools on as that test runs.
- **Small refactors, no behaviour change.** The key limit `Number(EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE) || 600` moved from `server.ts` into `publicKeyLimitPerMinute` (`platform/authenticate.ts`), so the server and the Studio read one rule; `platformAuthenticator` records which scope each check asks for (`platformKeyScopeOf`); `KeyScope` is now the type of the list `KEY_SCOPES`.
- **The page.** A "Policy Studio (today's rules)" disclosure in the developer view's observability pane, below the installation panel (`apps/web/app/chat/components/PolicyStudio.tsx`), through the web server's own route `/api/dev/policy`. Each rule set is a heading linked to its section of this document; every intent, tool, action, data read and key scope is given in plain words (`apps/web/app/chat/model/policy-studio.ts`), and an id the page has no words for says so and points here. A customer sees "The Policy Studio is for reviewers". Nothing on it can change a rule.
- **Tests.** `apps/api/src/routes/dev-policy.test.ts` (5): customer 403, reviewer 200 with every rule set, no sign-in 401, 404 for both roles with developer tools off; the answer equals the code's tables read directly; today's values pinned; a council installation and the settings that decide R8 and R9. `route-role-matrix.test.ts` gains the 404-when-off test for this route; `permissions.test.ts` and `permissions.inventory.test.ts` now list `policy.view`. Web: `PolicyStudio.test.ts` (4, renders the rules view to HTML: every rule set, each id in words, an unknown id pointing here, no control that changes anything), `policy-studio.test.ts` (3), and the developer route test now covers `/api/dev/policy`.
- **Gate manifest.** `docs/industrialisation/evidence/e07-gate-manifest.json` was regenerated (`pnpm eval:manifest`): it pins the files the evaluation gate depends on, and four of them changed and one was added.
- **Counts on the page** (follow-up after the PR #96 review). R9 says how many routes exist only while developer tools are on: the 20 "developer tool" routes, the trace and live-event routes, and the Policy Studio itself, 23 in all (24 since 16 December 2026, with the Settings panel's `GET /v1/dev/settings`, and 25 since 23 December 2026, with the partner and key list's `GET /v1/dev/partners`, both also reviewers only). Since the staff page `/admin` (E09, [doc 23](23-e09-admin-portal-inventory.md), section 3, item 9, 23 December 2026) those three reviewer-only routes are served with developer tools on or off, so R9 counts 22 and lists the three apart as `staffPageRoutes`. The reviewer queue's `GET /v1/dev/review-queue` (item 5, 23 December 2026) was briefly a 26th developer-only route on its branch; since 24 December 2026 (the owner's decision) it is served on `/admin` too, so R9 still counts 22 and `staffPageRoutes` lists six: those three, the queue, and the two decision routes its buttons call (`POST /v1/approvals/:approvalId/decision` and `PATCH /v1/challenges/:challengeId/status`, which were always registered and keep their own role checks). R3's count of routes any signed-in person may use says how many of them are among those. `route-role-matrix.test.ts` now reads the trace and live-event routes from their `devToolsOnly` mark, so a route given the mark must also answer 404 when the switch is off.
- **Mutation check** (files copied aside, changed, tested, copied back): changing `OFFER_TTL_MS` to 20 minutes failed the pinned-values test while the "equals the code's tables" test still passed (the answer followed the code, it was not copied); dropping the `advice` row from the Studio's R1 failed both; renaming an `ACTION_ROLES` action failed the pinned test.

## CODEOWNERS (14 December 2026)

Branch `e04/codeowners`. The `CODEOWNERS` half of item 4 (G3). Routine: it adds a file and a test and changes no code.

- **The file.** `.github/CODEOWNERS` names the owner (`@IcodeNet`, the repository owner's GitHub account) for the files behind R1 to R9 (section 1's "Where" column, including the code that applies a pack: `domain/records.ts`, `domain/writes.ts`, `platform/tool-bindings.ts`; and the partner rules in `routes/public-api.ts`). `server.ts` is left out on purpose: it holds two rule pieces (the platform-key limit's default and the start-up check that every approval has an executor), but owning it would ask for a review on almost every change. It also covers each domain's pack (`eunomia/domains/`), every file doc 13 marks "owner review first" (the intent classifier and router, the evidence checks in `verify/`, the policy log in `policy-audit/`, and the eval gate code in `packages/evals`), and itself.
- **What it does today.** GitHub asks the named owner to review any pull request that touches one of these paths. It does not block a merge until "Require review from Code Owners" is turned on in the branch's protection rules. That is the owner's choice and is listed for him in iCode HQ. Note: GitHub does not let a pull request's author approve it, and these pull requests are opened from the owner's own account, so with that setting on they could only be merged by an administrator overriding the rule (or by opening them from another account). GitHub reads the file from the branch a pull request merges into, so it applies to pull requests into `industrialisation/eunomia` now, and to `main` once it is merged there.
- **Test.** `apps/api/src/auth/codeowners.test.ts` (3 tests). Every path in the file must exist, because GitHub silently ignores a path that matches nothing, so a renamed rule file would lose its owner unnoticed. Every rule-set file named in section 1 (except `server.ts`) and every doc 13 file must be listed, and every line must name an owner. Mutation check (file copied aside, changed, tested, copied back): misspelling one path failed 2 tests; removing one line's owner failed 1; deleting the `verify/grounding.ts` line failed 1.

## Rule set fingerprints (14 December 2026)

Branch `e04/rule-set-fingerprints`, based on `industrialisation/eunomia` at commit `5c457f5` (#96). Item 2 of section 5, routine part only: it records which rules were in force and changes none. No file on doc 13's "owner review first" list was changed: `action-policy.ts` and `tool-authority-policy.ts` are only read, through the Policy Studio, and `policy-audit/` and the evaluation gate runners are untouched.

**What a fingerprint is.** The first 12 characters of a SHA-256 hash (a fixed-length summary of some text: the same text always gives the same summary, any change gives a different one) of one rule set's table, written as JSON with its keys in a fixed order. Two turns with the same R1 fingerprint were decided by the same R1 rules; an edit to a rule set changes that rule set's fingerprint and no other.

- **Where they come from.** `apps/api/src/policy/rule-set-versions.ts` (`ruleSetFingerprints`) hashes the tables of the Policy Studio's own answer, not copies. That answer moved, unchanged, from `routes/dev-policy.ts` to `apps/api/src/policy/policy-studio-view.ts` (`policyStudioView`), which the route re-exports: the route file loads the sign-in module, which refuses to load outside a server or a test unless sign-in is configured, and the evaluation scripts read a turn's versions too.
- **What each covers.** R1 every intent's decision and the deny-by-default row; R2 the tool registry and what an unlisted tool gets; R3 `ACTION_ROLES`, who sees whose records and `ANY_SIGNED_IN_ROUTES`; R5 the installation's domain pack (so a council installation has its own R5); R7 the three card time limits; R8 the key scopes and the calls a minute. Left out of R8 on purpose: the public API's route list (read from the running server, and empty where the public API is not served, so the same rules would get two fingerprints; which scope each route asks for stays pinned by `routes/dev-policy.test.ts`), and whether the limit came from a setting or the default (why it has its value, not what it is).
- **Today's values** (savings installation): R1 `d81ac5ff6503`, R2 `47717bd13e1d`, R3 `d5e25ac28c8b`, R5 `a66028247a64`, R7 `bf409a1870d6`, R8 `4f7e14d69ced`. A council installation (`brookfield`) differs only in R5, `e293594c880b`. R3 moved from `e536567b8840` to `d5e25ac28c8b` when the base was merged after #97, which marked two signed-in routes `devToolsOnly`. That mark is a real rule change, and it also added a field to the Studio's answer for R3. Since the fingerprint hashes that answer, a change to what the Studio shows for a rule set also gives a new fingerprint, even when no rule changed.
- **In the Policy Studio.** `GET /v1/dev/policy` answers `ruleSetFingerprints` (by rule set id). The panel ends with "Rule set fingerprints": a plain-English explanation of what a fingerprint is, then one line per rule set with its name in words, such as "R1 (what each kind of question may do): d81ac5ff6503".
- **On each turn.** `TurnVersions` (`apps/api/src/trace/versions.ts`) has a new field `ruleSets`, one line such as "R1 d81ac5ff6503, R2 47717bd13e1d, ...", made from the same Studio answer for the installation's domain. One text value, so the experiment comparison shows the whole line before and after ("ruleSets: R1 ... -> R1 ..."); the reader finds the changed rule set by comparing the two lines. It follows the file's rule for versions added later: a turn or experiment run saved before 14 December 2026 has no `ruleSets`, and that is "not recorded", never a difference (`TURN_VERSIONS_ADDED_LATER`, read by `dev/experiments.ts`). It is kept off `VERSIONS_ADDED_LATER`, which the evaluation runs' comparison (`packages/evals/src/run-comparability.ts`) also reads: their saved settings never hold `ruleSets`, so there it would read as "not recorded" on every run.
- **Left for the owner's review.** (1) The policy audit record (`policy-audit/`): recording which fingerprints decided each audited action is what makes replay against the audit log possible. (2) The evaluation config fingerprint (`preflight-environment.ts`, kept on every run record by `fscs-grounding-runner.ts`): adding `ruleSets` changes the gate runner's records and needs the drift accepted, as for `verifierSet` in [doc 15](15-e05-verifier-baseline.md). (3) The Langfuse trace metadata (the tracing tool's copy of each turn), not needed for this step.
- **Gate manifest regenerated.** `pnpm eval:manifest` was run because its pinned inputs changed: `trace/versions.ts` (and the two files it now reads, `policy/policy-studio-view.ts` and `policy/rule-set-versions.ts`), `routes/dev-policy.ts` (itself a pinned input, now a thin route over the moved view), `trace/run-context.ts` and `dev/experiments.ts`. No reply or verdict changes: the answer-check baseline and the offline gate inputs other than these are unchanged.
- **Tests.** `apps/api/src/policy/rule-set-versions.test.ts` (5): today's values pinned for a savings and a council installation; the same tables give the same values, whatever the key order; changing any one of the six tables changes exactly its fingerprint, and reordering rules counts as a change; R8 ignores the route list and the limit's source; a turn's `ruleSets` equals the Studio's. `routes/dev-policy.test.ts` checks the route's answer carries them; `routes/dev-experiments.test.ts` a run saved before `ruleSets` (unknown, not a difference) and a changed `ruleSets` line shown before and after. Web: `PolicyStudio.test.ts` checks the explanation and every line.
- **Mutation check** (files copied aside with `cp`, changed, tested, copied back with `cp`): `OFFER_TTL_MS` 15 to 20 minutes in `writes/service.ts` changed only R7 and failed the pinned test; one refusal wording in `auth/permissions.ts` changed only R3; turning `builtinFaq` on in `domains/councils/pack.json` changed only the council's R5.
