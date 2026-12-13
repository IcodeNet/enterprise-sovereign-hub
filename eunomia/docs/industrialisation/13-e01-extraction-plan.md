# E01 audit and plan: platform extraction and modularisation

Date: 13 December 2026. Branch `e01/extraction-plan`, based on `industrialisation/eunomia` at commit `dfb0551` ("E12: @eunomia/client, a typed client for the partner API", [PR #50](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/50)). Issue: [#2](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/2). Its acceptance test is: "Existing savings and council regression suites pass; third fixture installation starts without core edits."

Everything below was measured with free, offline checks. No model was called and nothing was downloaded. The measuring script is `eunomia/scripts/check-boundaries.mjs` (run `node scripts/check-boundaries.mjs` from `eunomia/`).

## 1. Current state, measured

### The three layers, and what "core" means here

| Layer | What it is | Where it lives today |
|-------|------------|----------------------|
| Core | The same for every client and domain: the turn pipeline, guards, verifiers, tracing, approval, auth, storage, the eval harness, developer tools, the web shell. | Every shipped (non-test) TypeScript file under `apps/api/src`, `apps/web/app` and `packages/*/src` that is not listed in the next two rows. 375 files. |
| Domain code | Code that exists only for one domain. Savings: 15 files. Councils: 2 files. | Savings: `packages/tools/` (the savings tools and the sample-data store; since PR 5 its `src/kit.ts`, the domain-neutral tool kit, counts as core), `packages/savings-engine/`, `apps/api/src/goals/`, `apps/api/src/domain/routers/savings.ts`, `apps/api/src/dev/savings-platform.ts`, and the goal screens in the web app (`app/api/goal/`, `chat/model/goal.ts`, `chat/hooks/useGoal.ts`, `GoalCard.tsx`, `GoalSuggestionRow.tsx`). Councils: `domain/routers/councils.ts` and `dev/council-platform.ts`. |
| Domain data | Wording, intents, rules, floor text, sample data. JSON only, no code. | `domains/savings/`, `domains/councils/`, `domains/core/questions/`. |
| Installation | One client's settings: branding, wording overrides, corpus, tool endpoints. JSON only. | `clients/eunomia/`, `clients/brookfield/` (a council), `clients/tidewell/` (a savings platform). |

The split between "core" and "domain code" is my reading of [`docs/installation-extraction.md`](../installation-extraction.md); the file lists are at the top of the script and are the thing to correct if the owner disagrees. Test files are left out of the counts.

### Coupling inventory

"Coupling" here means one file importing another across a layer line. The one that matters is core importing domain code, because the core should not know a domain exists.

| Direction | Import lines | Meaning |
|-----------|-------------:|---------|
| Core into savings code | 48 | The problem to remove |
| Core into councils code | 2 | The problem to remove |
| Savings code into core | 15 | Allowed (a domain may use the core) |
| Councils code into core | 3 | Allowed |
| Savings into councils, or back | 0 | Good |

The 50 core-into-domain lines are 48 distinct file pairs, in 34 core files, reaching 13 domain modules. By target:

| Domain module imported by core | Import lines | Core files that import it (examples) |
|---|---:|---|
| `packages/tools` (savings tools plus the shared tool plumbing, see 3.1) | 20 | `agent/eunomia-agent.ts`, `agent/intent-classifier.ts`, `agent/online-composer.ts`, `approval/executors.ts`, `server.ts`, `routes/chat-turn.ts`, `trace/versions.ts`, `trace/langfuse-telemetry.ts`, `writes/kinds.ts`, `writes/service.ts`, `platform/tool-bindings.ts`, five files in `packages/evals/src` |
| `apps/api/src/goals/` (savings goals) | 19 | `goal-facts.ts` is imported 9 times, including by `trace/service.ts`, `trace/store.ts`, `trace/turn-telemetry.ts`, `routes/turn-outcome.ts`, `routes/public-api.ts`; `goal-store.ts` 7 times, including `server.ts:89`; `goal-cues.ts` twice (`routes/chat.ts:1`, `routes/chat-turn.ts:11`) |
| Web goal screens | 4 | `chat/page.tsx:9` and `:20`, `EunomiaThread.tsx:33`, `model/customer-record.ts:6` |
| Intent routers | 4 | `agent/intent-router.ts:17` and `:18` (a fixed list of two routers), `agent/intent-classifier.ts:6` and `:19` |
| Dev "platform" servers | 3 | `scripts/records-server.ts:19,20`, `writes/test-savings-platform.ts:15` |

Full file and line list: run the script with no arguments. Savings wording written into core files is a second, rougher measure (a word search, not an import): 36 core files hold 192 lines that name savings things (savings, FSCS for the UK Financial Services Compensation Scheme that protects deposits, ISA for an Individual Savings Account, a UK tax-free savings account, notice account, the savings tool names). The biggest are `agent/eunomia-agent.ts` (73 lines), `packages/evals/src/eval-cases.ts` (11), `agent/tool-authority-policy.ts` (9), `web/.../adaptive-prompts.ts` (8) and `approval/executors.ts` (7). Treat this as a pointer, not a count of defects: some of those lines are examples or comments.

Two structural findings sit behind the numbers:

A **pack** is a domain's data folder (`domains/<name>/pack.json` and its files): its wording, intents, rules and the name of its router.

1. The core's `Intent` type is a closed list that includes the savings intents (`balance`, `coverage`, `products`, `simulation`, `portfolio`) at `agent/intent-classifier.ts:21`. A pack's `intents` list is checked against it. A new domain with its own intents cannot be added from data alone.
2. Routers (the code that decides what a question is about) are registered in a fixed table in `agent/intent-router.ts` (savings, councils). A pack names its router; an unknown name stops the API at start-up.

## 2. Does "a third fixture installation starts without core edits" hold today?

I tried it, then deleted every throwaway file (`git status` shows only the new script, allow-list and this document).

| Try | What I added | Result |
|-----|--------------|--------|
| A second council | `clients/<new>/` copied from Brookfield, with a new `clientId` and name | Starts. `GET /v1/installation` shows the new name; a chat turn returns 200 in the new council's name. |
| A second savings platform | `clients/<new>/` copied from the Eunomia instance, new `clientId` | Starts. Savings features on; chat returns 200. |
| A new domain | `domains/<new>/pack.json` copied from councils, and a client using it | Starts, but only because its pack says `"router": "councils"`, so it borrows the councils router. Its intents must still be a subset of the closed `Intent` type. A domain with its own rules needs a new router file and a line in the router table, which is a core edit. |

So the answer is: **yes for a third installation of an existing domain, no for a third installation of a new domain.** The issue's wording ("third fixture installation") is most naturally the first case. That held only by example until PR 2: nothing in the test suite did it, so a later change could break it silently. **PR 2 is done** (13 December 2026): `apps/api/src/domain/third-fixture.test.ts` now does it on every test run (see section 3). The new-domain case is worth a separate, explicit acceptance line (see PR 8).

Notes from the try: the clients folder is found by a fixed path (the constant `CLIENTS_DIR` in `apps/api/src/dev/labels.ts`), so a fixture must sit under `eunomia/clients/` or be passed in by the test. **Since PR 2 (13 December 2026):** the clients folder can be supplied with the environment variable `EUNOMIA_CLIENTS_DIR` (read once, at start-up; unset, it is the repository's `clients/` as before, so production is unchanged). `packages/tools/src/mock-store.ts` reads the same variable for an installation's own sample data. The evaluation suites still use the fixed path to the repository's `clients/` folder and do not read the setting: `packages/evals/src/record-turn-suite.ts`, `faq-turn-suite.ts`, `faq-answer-runner.ts` and `question-coverage.ts`. That is acceptable because they are not the API: they score the installations shipped in the repository, so the repository folder is the one they should read. A custom clients folder only matters for a running API. **Fixed 13 December 2026 ([issue #73](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/73) item 3):** with the setting on, the developer view used to show file paths (profiles, theme, logo, tool bindings, installation and corpus folders) from the custom folder's parent, so files outside that folder, such as a domain's, appeared as `../…` paths. Now, with the setting on, a path inside the configured folder is shown from it and named by the setting, for example `$EUNOMIA_CLIENTS_DIR/brookfield/theme.json` (read `$EUNOMIA_CLIENTS_DIR` as "the folder that setting names"); a path in the repository keeps its repository path, such as `domains/savings/customers.json`; anything else is shown in full; never `../…`. The rule is one function, `shownPath` in `apps/api/src/dev/labels.ts`. With the setting unset, every path is exactly as before: `apps/api/src/routes/dev-view-paths.test.ts` compares the developer view of each installation in `clients/` with `apps/api/src/routes/__golden__/dev-view-paths.json`, captured from the code before the change. The web app shows these strings as given, so it needed no change. The default domain when an instance names none is savings (`domain/domain-pack.ts:225`), and `scripts/records-server.ts:24` tests for the literal domain "savings".

Regression check on this commit: the API suite ran 762 tests, 734 passed, 0 failed, 28 skipped (database tests skipped, no PostgreSQL here).

## 3. Sequenced plan

Two checks named below: **golden-turn tests** replay recorded chat turns and fail if the reply or its policy-audit record changes; the **offline eval gate** (`pnpm eval:gate`) is the full evaluation gate: it scores the agent on saved test cases and runs its other checks (a preflight probe, review-queue routing, a drift monitor and an event-hygiene check), all without calling a model, and fails if a score drops below its floor. `pnpm eval:run` runs the scoring alone.

Each PR is reviewable alone and carries its own check. Typecheck below means running the TypeScript compiler to catch type errors without building. Sizes: S under about 150 changed lines, M up to about 500, L above that. Order is by risk, lowest first. Per [`05-implementation-plan.md`](05-implementation-plan.md), E01 moves code only after E02 (authentication) and E08 (storage) land; PRs 1 and 2 move nothing and can go first.

| # | PR | Size | Check that proves it | Risk |
|---|----|------|----------------------|------|
| 1 | Boundary check in CI (continuous integration: the automatic "Eunomia checks" that run on every pull request): this PR already adds `scripts/check-boundaries.mjs` and `scripts/boundary-allowlist.json` (today's 48 pairs); PR 1 adds a step in `.github/workflows/eunomia-pr.yml` that runs it. Fails on any new core-into-domain import, and on a list entry whose import is gone, so the list only shrinks. Add a unit test of the script on a small fake tree. | S | The script's own test; CI step red when a test import is added. | None (no product code) |
| 2 | **Done 13 December 2026.** Third-fixture smoke test (a quick check that the app starts and answers at all): a test that builds a throwaway installation folder in a temp directory (a new council and a new savings platform, from copies of the smallest folders) and boots the app, with the clients folder passed in (a small change to accept a directory). Asserts `/v1/installation` and one chat turn, and that no savings tool runs for the council. Built as `apps/api/src/domain/third-fixture.test.ts` (copies Brookfield and Eunomia's own folder into a temporary clients folder with new ids and names; offline, under a second), with the new setting `EUNOMIA_CLIENTS_DIR` supplying the folder. | S | The test itself; it fails if the setting is ignored or if the council copy runs a savings tool (both tried). | Low |
| 3 | **Done 13 December 2026.** Move `goals/goal-facts.ts` types the trace code uses into a neutral "turn facts" type in core; trace, outcome and public API stop importing goals. Built as `apps/api/src/shared/turn-facts.ts` (see the note after PR 1 below). | S | Typecheck, trace and golden-turn tests unchanged; allow-list shrinks by 5 or more. | Low |
| 4 | Router registry from a function call, not a fixed table: the savings and councils routers register themselves from one small bootstrap file. Core stops importing both. | S | Router tests; unknown router name still stops start-up; allow-list drops 3 pairs (4 import lines). | Low. Touches intent classification, see flags. |
| 5 | **Done 13 December 2026.** Split `packages/tools` into a domain-neutral tool kit (`ToolContext`, `ToolContractError`, `aroundToolCall`, the call observer, `issuesOf`, `FaqSearch`) and the savings tools plus store. Core and `domain/records.ts` import only the kit. | M | Typecheck; tools, records and tracing tests unchanged; allow-list drops about 8. | Medium: wide import churn, mostly mechanical |
| 6 | Goals behind a domain feature interface: goal store, cues and routes registered only when the pack has `features.goals`; the server and chat routes call a hook, not `goal-store`. Web goal screens loaded only when the installation says so. | L | Savings goal tests, Brookfield "no goals" test, Playwright goal flow; allow-list drops about 14. | Medium |
| 7 | Savings tools out of the agent: `eunomia-agent.ts`, `online-composer.ts`, `executors.ts`, `writes/kinds.ts` take a tool set from the pack's bound tools instead of importing the savings tool list. Move the 73 savings-word lines of `eunomia-agent.ts` into the savings pack or a savings module. | L | Golden-turn tests, savings and council regression suites, offline eval gate: identical results before and after. | High: this is the turn pipeline |
| 8 | Intents as data: replace the closed `Intent` type with the pack's declared list plus the core's few fixed ones (about, unknown, record, write, faq, advice). Add a test where a new domain with its own router and intents boots from a folder in a test directory. | L | The third-fixture test grows a new-domain case; typecheck. | High: type used everywhere |
| 9 | Dev servers and evals: `records-server`, `test-savings-platform` and the five eval files choose a domain's sample platform by name, not by import. | M | `pnpm test`, `eval:run`, `eval:gate` unchanged. | Low to medium |
| 10 | Remove the last allow-list entries and make the check strict (no list). Update [`docs/installation-extraction.md`](../installation-extraction.md) and the wiki pages. | S | Check passes with an empty list. | Low |

**PR 1 done (13 December 2026, branch `e01/boundary-check-ci`).** The "Eunomia checks" workflow (`.github/workflows/eunomia-pr.yml`) now runs `node scripts/check-boundaries.mjs --check` from `eunomia/` as the step "Layer boundary check", with the other offline checks before the build. It reads import lines only and runs no product code. It fails in three cases, and each failure message says what to do and points here:

- a new core-into-domain import: remove it (move what the core needs into core code, or let the domain register itself); do not add it to `scripts/boundary-allowlist.json`, per section 4; if it cannot be avoided yet, split the PR or ask the owner in it;
- an allow-list entry whose import is gone: delete that entry in the same PR, so the list only shrinks;
- one domain importing another domain's code (savings and councils): move the shared part into core; there is no allow-list for this.

On the base at the time (commit `e3e6790`, with every PR merged since #52) the check passed with the same 48 pairs: no new couplings and no stale entries, so the allow-list is unchanged. The script gained a `--root <folder>` option so its test (`scripts/check-boundaries.test.mjs`, run by `pnpm test`) can check small fake trees: no cross-layer imports passes; a new core-into-domain import fails; an allow-listed one passes; a stale entry fails; domain-into-core passes; domain-into-domain fails. Each of the script's three failure rules, and the "do not add it" message, was broken in turn on a copy and the test failed each time.

Follow-up (issue #71): `--root` with no value, or with a folder that does not exist, now prints one plain line and exits 2 (a usage error) instead of a stack trace or a silent fall back to the real tree. The same holds for `--root=<folder>`, for a path that is a file ("not a folder"), and for any argument the script does not know, so a typo cannot quietly check the real tree. The domain-into-domain message now points at the third rule of this note instead of section 1, and a test reads this document to confirm that rule is still here. All of these have tests.

**PR 3 done (13 December 2026, branch `e01/turn-facts`).** The two shapes the core borrowed from the savings goal code now live in core, in `apps/api/src/shared/turn-facts.ts`: `TurnFact` (one fact the reply may restate, as a label and a value) and `TurnRecordRef` (which saved record, and which version of it, was in force for a turn), plus `turnRecordRef`, the two-line function that copies a record's id and version for the trace. The trace (`trace/service.ts`, `trace/store.ts`, `trace/turn-telemetry.ts`), the turn outcome (`routes/turn-outcome.ts`), the public API (`routes/public-api.ts`), `routes/chat.ts`, `routes/inbound.ts` and `agent/eunomia-agent.ts` now import from there. `goals/goal-facts.ts` re-exports them under their old names (`GoalFact`, `GoalRef`, `goalRef`), so savings code and its tests are unchanged. The stored field keeps its name `goalId`, so stored traces and API replies are byte for byte the same. `routes/chat-turn.ts` still imports `goalFacts` (the savings wording of a goal), which is savings logic and stays for PR 6. The allow-list went from 48 to 40 pairs (8 removed). Checks, before and after: the offline eval gate output is identical apart from timestamps; `verifier:baseline --check` matches (48 cases: 28 passed, 20 refused, 11 known failures, 0 unexpected); `pnpm test` passes (API 845 tests, 799 passed, 46 skipped without a database; with PostgreSQL all 845 passed); the gate manifest was regenerated because nine pinned code files changed and one was added; `goal-facts.ts` now holds aliases and a re-export.

**PR 5 done (13 December 2026, branch `e01/tool-kit`).** The domain-neutral tool kit is one new file, `packages/tools/src/kit.ts`, served as the subpath `@eunomia/tools/kit` (an `exports` entry in `packages/tools/package.json`). It holds `ToolContractError`, the call observer (`ToolCallObserver`, `setToolCallObserver`, `aroundToolCall`), `issuesOf` and `FaqSearch`, and a base `ToolContext` (`customerId` and `faqSearch`). Checking the list above against the code: `ToolContext` as it stood was not domain-neutral, because it carried `savings`, the savings data source. So the kit holds the neutral part and the savings tools' `ToolContext` (still exported from `@eunomia/tools` under the same name) widens it with `savings`. The savings tools now record a call through `aroundToolCall` instead of reading the observer directly (the same check, done at call time as before). `eunomia-tools.ts` re-exports the kit's names, so `@eunomia/tools` still offers every name it did and no savings file or test changed. Why a subpath and not a new package: a package would have meant a lockfile change, a new dependency in three `package.json` files, a line in both Dockerfiles and an entry in the gate manifest's package map; the subpath needs one `exports` entry. The boundary check needed one change to its layer lists: `CORE_INSIDE_DOMAIN` in `scripts/check-boundaries.mjs` names `packages/tools/src/kit.ts` as core although it sits in the savings folder, so importing it is not a coupling and the kit itself fails the check if it ever imports savings code (a new test in `scripts/check-boundaries.test.mjs` covers both). `domain/records.ts`, `knowledge/corpus-faq.ts`, `routes/chat-turn.ts` and `trace/langfuse-telemetry.ts` now import only the kit. The allow-list went from 40 to 36 pairs (4 removed, not the 8 estimated): the other core importers of `@eunomia/tools` use savings tools, data or the store (PRs 7 and 9), and two that need only the kit are on the owner-review list and were not edited: `agent/intent-classifier.ts` (the type `ToolContext`) and `packages/evals/src/degradation-suite.ts` (`ToolContractError`). Switching each to `@eunomia/tools/kit` is a one-line import change that removes one more pair, for the owner to approve. Checks, before and after: the offline eval gate output is identical apart from timestamps and run ids (each run from a fresh online-events file; that file grows with every run, so two runs in a row differ in their event counts whatever the code); `verifier:baseline --check` matches (48 cases: 28 passed, 20 refused, 11 known failures, 0 unexpected); `pnpm test` passes (API 845 tests, 799 passed, 46 skipped without a database; with PostgreSQL all 845 passed); typecheck, lint, format and `pnpm build` pass; the gate manifest was regenerated because six pinned code files changed and one (`kit.ts`) was added.

After each PR, run the check from PR 1 and `pnpm test`; the allow-list file must be smaller than before or the PR must say why not.

### Areas that need an owner review first

These files decide policy, check evidence or gate evaluations. The owner reviews which changes to them are routine before PRs 4, 7, 8 and 9 start:

- `agent/action-policy.ts` and `agent/tool-authority-policy.ts` (decide which actions need approval and which tool may run for which intent; PR 7 and PR 8 touch their savings entries).
- `agent/intent-classifier.ts` and `agent/intent-router.ts` (the "ladder" is the ordered list of classifiers tried in turn, cheapest first; the "circuit breaker" stops calling a failing classifier for a while; PR 4 and PR 8).
- `verify/grounding.ts`, `verify/live-grounding.ts`, `verify/answer-completeness.ts` (checks that an answer is backed by evidence). The script found one savings word in `live-grounding.ts`; PRs here do not need to edit it.
- `policy-audit/` (23 files, the tamper-evident policy log). Not touched by any PR above.
- `packages/evals` gate and comparison code (`fscs-grounding-runner.ts`, `jev-paradigm-compare-core.ts`, `degradation-suite.ts`, `adversarial-suite.ts`, `preflight-probe.ts`). PR 9 changes only how they pick sample data, not how they score.

## 4. Risks and what not to do

- Do not move code before E02 and E08 land (agreed in the plan); the moves would collide with their changes in `server.ts` and the stores.
- Do not change behaviour while moving. Every PR from 3 on must leave the golden-turn tests, the offline eval gate (`pnpm eval:gate`) and the savings and council suites with identical results. If a test must change, that is a separate PR.
- Do not touch prompts or tone. The record shows a prompt wording change cost the FSCS grounding eval (a scored test that answers about deposit protection quote their sources) several points ([`installation-extraction.md`](../installation-extraction.md), step 3).
- Do not grow the allow-list to get a PR through. Fixing the import or splitting the PR is the answer.
- The script reads imports with a pattern match, not the TypeScript compiler. It counts type-only imports, ignores dynamic paths it cannot resolve, and the file lists at its top are a judgement. A reviewer should treat a "clean" result as "no known imports", not proof of independence. Moving to the compiler's API is a later option.
- Only the offline path was run. The .NET end-to-end suite (tests written in C# that drive the running API from outside), Playwright (browser tests that click through the web app) and the container builds were not run for this document.
- The check compares file pairs, not lines: a new import line inside a pair that is already on the allow-list passes unnoticed. Reviewers should still read import changes in allow-listed files.
- Several "savings" words in core are in comments and examples; deleting them is cosmetic and should not be bundled with a move.
