# E05 verifier baseline: today's reply checks, frozen and measured

Date: 13 December 2026. Branch base: `industrialisation/eunomia` at [`aa8294b`](https://github.com/IcodeNet/enterprise-sovereign-hub/commit/aa8294ba1ec132e1e23299e0582c4a64eb353e52) ("docs(eunomia): E01 extraction audit and plan, with a boundary check").

This is the first step of E05, the workstream for checking replies against their evidence ([issue #6](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/6)). Its scope here is routine only: give the checks that exist today a version number, write down how they score a fixed set of known cases, and list where they are known to be wrong. No check decides differently after this change. New ways of checking replies (for example, splitting a reply into separate claims and checking each one against the sources, a new checking model, or new scoring) are out of scope: issue #6 keeps them for a separate, reviewed scope.

Words used below:

- **Reply**: the text the customer is shown.
- **Evidence**: the facts the reply was written from: the tool result (its title and its rows, each a label and a value, such as "FSCS limit: £120,000.00 per person, per bank") and the customer's saved goal, if one is in force.
- **Check** (in the code, a *verifier*): a function that reads a reply and its evidence and returns a **verdict**: passed or not, a **category** that names the kind of failure (`none` when it passed) and a one-line reason.
- **Deterministic**: the same input always gives the same verdict. All the checks here are plain code (patterns and comparisons). None calls a model.
- **FSCS**: the Financial Services Compensation Scheme, the UK scheme that protects savings up to a limit per person, per banking group if a bank fails. The limit in the evidence is £120,000 since 1 December 2025; before that it was £85,000.
- **Pence / minor units**: the checks compare money in pence, so £85,000 is 8,500,000.

## 1. The checks in the set

The set is versioned by `VERIFIER_SET_VERSION` in [`apps/api/src/verify/verifier-set.ts`](../../apps/api/src/verify/verifier-set.ts). Version `"1"` is the set as described here.

| Check id | File | What it does in plain English |
|----------|------|-------------------------------|
| `grounding-grader` | [`verify/grounding.ts`](../../apps/api/src/verify/grounding.ts) (`gradeGrounding`) | Finds every £ amount in the reply. Fails, in this order: `stale_assertion` if one is a figure the caller lists as outdated (the FSCS eval suite lists £85,000 and the old joint figure £170,000); `wrong_value` if one is a figure the case forbids; `ungrounded_number` if one is not in the evidence; `wrong_value` if a required figure or a required fact in words (such as "December 2025") is missing; `unattributed_figure` if a required figure is not tied to the bank it belongs to in its own sentence or the one before. Dates are read in any common form ("December 1, 2025", "01/12/2025"). It checks that figures come from the evidence, not that they are true. |
| `grounding-figures` | [`verify/live-grounding.ts`](../../apps/api/src/verify/live-grounding.ts) | The grader above with only the evidence given: every £ amount in a model-written reply must be in the tool result or the saved goal. |
| `joint-split-explained` | same file | When the evidence holds a joint account, the reply must say "joint" and give that account's total and the customer's share. |
| `claims-supported` | same file | Checks claims in words against the evidence: `joint_account_invented` (speaks of the customer's joint account when there is none), `figure_wrong_bank` (puts a figure at a bank whose rows do not hold it), `protection_contradicted` (says money is not protected when none is unprotected, or that all of it is protected when it is not). For `protection_contradicted` only, a sentence with "if", "would", "could", "any", "anything" or "whatever" is treated as a general rule, not a claim about this customer, and skipped; the other two claim checks still read such sentences. |
| `answer-completeness` | [`verify/answer-completeness.ts`](../../apps/api/src/verify/answer-completeness.ts) | Works out the kind of value the question asks for (a duration, a date, a rate or an amount) and fails with `value_missing` if the reply and the card show no value of that kind. It never judges whether the value is right. |

## 2. Where they run

- **Before a model-written reply is served.** In [`routes/chat-turn.ts`](../../apps/api/src/routes/chat-turn.ts), `checkGrounding` runs the three live checks (`LIVE_REPLY_VERIFIERS`: figures, joint split, claims) on every reply a model wrote, through `verifyAll` in [`packages/pipeline`](../../packages/pipeline/src/index.ts), which counts a check that crashes as failed. If any fails, the customer gets the reply built from the evidence alone instead, and the verdicts go to the trace (the stored record of the turn). Replies built from the evidence alone are not checked here; a test in [`live-grounding.test.ts`](../../apps/api/src/verify/live-grounding.test.ts) proves they pass.
- **On every served lookup reply, for the record only.** `completenessRecords` in the same file runs `answer-completeness` on balance, coverage, products and FAQ replies, model-written or not. It changes nothing the customer sees.
- **In the evaluation suites** ([`packages/evals`](../../packages/evals)): the FSCS grounding runner ([`fscs-grounding-runner.ts`](../../packages/evals/src/fscs-grounding-runner.ts)) scores local-model replies with `gradeGrounding`; the routing-and-figures suite ([`routing-figures-suite.ts`](../../packages/evals/src/routing-figures-suite.ts)) and the FAQ row scorer ([`scoring/faq-row.ts`](../../apps/api/src/scoring/faq-row.ts)) use `answer-completeness` to count partly answered turns.

## 3. The regression suite and the baseline report

- **Cases**: [`apps/api/src/verify/baseline-cases.ts`](../../apps/api/src/verify/baseline-cases.ts) holds 48 cases, each a reply, its evidence (or question) and the verdict today's checks give it. The evidence is copied into the file (the tool results for mock customers 001, 004 and 006 as they stood on 13 December 2026), so a change to the mock data never moves a verdict; only a change to a check can. Most cases come from incidents and measurements already on record in the existing tests; the rest are edge cases and the known failures in section 5.
- **Tests**: [`baseline-cases.test.ts`](../../apps/api/src/verify/baseline-cases.test.ts) runs each case as its own test, checks the case ids are unique, checks every known failure is described in this document, builds the report twice to prove it is identical, and compares it with the committed copy. It runs with the rest of the API tests (`pnpm --filter @eunomia/api test`), offline.
- **Report**: [`evidence/e05-verifier-baseline.json`](evidence/e05-verifier-baseline.json), built by [`verify/verifier-baseline.ts`](../../apps/api/src/verify/verifier-baseline.ts). It holds the set version, totals, the count of each category per check, the cases under each known failure, and every case's verdict and reason. It has no dates or timings, so the same code always gives the same bytes.

To regenerate or check it, from `eunomia/`:

```
pnpm --filter @eunomia/api verifier:baseline           # rewrite the JSON file
pnpm --filter @eunomia/api verifier:baseline --check   # compare only; exit code 1 if it differs
```

Both stop with exit code 1 if any case's verdict differs from the one the case table records (`unexpected` in the totals).

**In the pull-request checks.** Since 13 December 2026 (item 4 in section 7) [`.github/workflows/eunomia-pr.yml`](../../../.github/workflows/eunomia-pr.yml) runs `pnpm --filter @eunomia/api verifier:baseline --check` from `eunomia/` as its own step, "Answer-check baseline is up to date", just after the gate manifest step. It runs offline (no model, no network, no secrets) and fails when today's report differs from the committed one, so a moved verdict or reason shows in CI by name rather than only as one failing API test. Its message says how to fix it: regenerate the report with `pnpm --filter @eunomia/api verifier:baseline`, review the changed verdicts in the diff, raise `VERIFIER_SET_VERSION` if a check changed (then follow the steps in section 6, "When the version is bumped"), and commit the report. No check decides differently: the step only compares.

## 4. Baseline numbers (verifier set version 1)

48 cases: 28 passed, 20 refused, 0 unexpected. 11 cases are known failures (section 5).

| Check | Cases | Passed (`none`) | Refused, by category |
|-------|------:|----------------:|----------------------|
| `grounding-grader` | 15 | 8 | `wrong_value` 3, `ungrounded_number` 2, `stale_assertion` 1, `unattributed_figure` 1 |
| `grounding-figures` | 5 | 3 | `ungrounded_number` 2 |
| `joint-split-explained` | 6 | 3 | `joint_split_missing` 3 |
| `claims-supported` | 12 | 8 | `protection_contradicted` 2, `joint_account_invented` 1, `figure_wrong_bank` 1 |
| `answer-completeness` | 10 | 6 | `value_missing` 4 |

The report was generated twice from the same code and the two files were byte-for-byte identical (`cmp` reported no difference).

These numbers describe a fixed table of chosen cases, not live traffic: they show what the checks do on those inputs, not how often they are right in use.

## 5. Known failures

Each case below asserts today's wrong verdict, so that a fix shows up as a changed verdict. "False pass" means the check lets through a reply it should refuse; "false refusal" means it refuses a reply that is fine.

- **KF-1 Money written without a £ sign is not seen** (false pass; `grounding-grader`, and so `grounding-figures`). Only amounts written as "£85,000", "£85k" and the like are found. "eighty-five thousand pounds" (case GG-12) and "85,000 pounds" (GG-13) both pass, though each states the outdated limit.
- **KF-2 A fair rounding is refused** (false refusal; `grounding-grader`). "about £158,000" when the evidence holds £157,500.00 fails as `ungrounded_number` (GG-14). On a model reply this means the evidence-built reply is served instead.
- **KF-3 Rates and other non-money numbers are not checked** (false pass; `grounding-grader`). "pays 7.5% AER" with no rate in the evidence passes (GG-15). AER is the annual equivalent rate, the yearly interest a savings account pays.
- **KF-4 A grounded figure with the wrong meaning passes the figures check** (false pass; `grounding-figures`). "£65,000.00 of your savings is above the limit" passes because £65,000.00 is in the evidence (as one bank's balance) (GF-05). `claims-supported` catches some of these, but not this wording, since no bank is named.
- **KF-5 The joint split in shorthand is refused** (false refusal; `joint-split-explained`). "£60k" and "£30k" are not matched to "£60,000.00" and "£30,000.00" (JS-06).
- **KF-6 A protection claim in a sentence with "if", "would", "could", "any", "anything" or "whatever" is skipped** (false pass; `claims-supported`, `protection_contradicted` only; the joint-account and wrong-bank checks still read these sentences). "If you are wondering, the excess is not covered." passes for a customer with nothing unprotected (CS-10).
- **KF-7 A nil figure anywhere in the sentence excuses it** (false pass; `claims-supported`). "£0.00 is above your limit, but £92,500.00 is not protected." passes, because "£0.00" in the same sentence is read as agreeing that none is unprotected (CS-11).
- **KF-8 Values in words or month-first dates are not seen as answers** (false refusal; `answer-completeness`). "ninety days' notice" (AC-08) and "December 1, 2025" (AC-09) are recorded as `value_missing`, though each answers the question. The grounding grader reads month-first dates; this check does not.
- **KF-9 "now" and "today" count as a date** (false pass; `answer-completeness`). "When will my fixed saver mature?" answered "You can check that now in the app." is recorded as answered (AC-10).

## 6. Where the version is recorded

Since 13 December 2026 (item 1 in section 7) the version is recorded everywhere the project already records what produced a result, beside the prompt, data and release versions. No check decides differently: only the record of which checks ran is new.

- **On every turn and trace.** `TurnVersions` in [`trace/versions.ts`](../../apps/api/src/trace/versions.ts) has a `verifierSet` field, filled from `VERIFIER_SET_VERSION`. It goes into each stored turn's context (`context.versions`, [`trace/run-context.ts`](../../apps/api/src/trace/run-context.ts)), into each experiment run (`versions`, [`dev/experiments.ts`](../../apps/api/src/dev/experiments.ts)) and into the Langfuse trace metadata as `verifierSetVersion` ([`trace/langfuse-telemetry.ts`](../../apps/api/src/trace/langfuse-telemetry.ts); Langfuse is the tracing tool the project uses).
- **In the eval config fingerprint.** `configFingerprint` in [`packages/evals/src/preflight-environment.ts`](../../packages/evals/src/preflight-environment.ts) (the short list of settings that decide whether two eval results can be compared) has `verifierSet`. The FSCS grounding runner keeps that fingerprint on every run record (`instanceConfig`), and the gate manifest ([`evidence/e07-gate-manifest.json`](evidence/e07-gate-manifest.json), the list of every file and setting the offline gate depends on) lists it under `versions`.
- **The accepted fingerprint was updated the documented way.** Adding the field made the preflight report drift ("verifierSet (none) -> 1"). It was accepted on purpose by running `EUNOMIA_ACCEPT_CONFIG_DRIFT=1 pnpm eval:preflight`, which rewrote [`data/eval-config-fingerprint.json`](../../packages/evals/data/eval-config-fingerprint.json); the gate manifest was then regenerated with `pnpm eval:manifest`, as [16-e07-gate-pinning.md](16-e07-gate-pinning.md) requires after accepting drift.

**Older saved runs.** Runs and records saved before this change have no `verifierSet`. A missing value means "not recorded" (unknown), never a difference, so an old run still compares with a new one:

- Experiment comparisons (`compareRuns`): `versionDifferences` leaves out a version listed in `VERSIONS_ADDED_LATER` ([`trace/versions.ts`](../../apps/api/src/trace/versions.ts)) when either run lacks it, so the two runs stay comparable if nothing else changed. The new `unknownVersions` names it instead (for example "verifierSet: not recorded on the earlier run"), the comparison returns that list as `unknown`, and the Scenario Player's summary line shows it ("Same versions where both runs record them; unknown: ..."). When both runs record it and the values differ ("verifierSet: 1 -> 2"), that is a difference like any other. Since 14 December 2026 the experiment comparison reads `TURN_VERSIONS_ADDED_LATER`, which adds the rule-set fingerprints (`ruleSets`, [doc 14](14-e04-policy-inventory.md), "Rule set fingerprints"); the evaluation runs' comparison still reads `VERSIONS_ADDED_LATER`.
- Eval run records (`runDifferences` in [`run-comparability.ts`](../../packages/evals/src/run-comparability.ts)): the same rule inside the instance config. `unknownSettings` names the setting that one record lacks. Every other setting is compared exactly as before.
- Stored turns: `context.versions` is typed so that `verifierSet` may be absent on a turn stored before this date; nothing fills it in with a guess.

The accepted fingerprint file is the one place this rule does not apply: it describes the current configuration, not an old run, so it was updated as described above.

**When the version is bumped** (a check changed, section 7 item 5), the same steps follow: the preflight reports drift until it is accepted with `EUNOMIA_ACCEPT_CONFIG_DRIFT=1 pnpm eval:preflight`, and `pnpm eval:manifest` is run again; experiment runs on either side of the bump show "verifierSet: 1 -> 2" and are not compared as like for like.

## 7. Proposed next routine PRs

1. **Done 13 December 2026:** record `VERIFIER_SET_VERSION` in `TurnVersions` (as `verifierSet`) and in the eval config fingerprint, with the fixtures, the fingerprint file and the experiment comparison updated in the same PR (section 6).
2. Add the verdict each case should have to the case table beside today's verdict, so the report also counts how many cases each check gets right. That is a measurement of today's checks, not a new check.
3. Grow the case table from replies already on record (the 4 and 5 November 2026 runs named in the existing tests), keeping customer data out.
4. **Done 13 December 2026:** add `pnpm --filter @eunomia/api verifier:baseline --check` to the Eunomia pull-request checks as its own named step ("Answer-check baseline is up to date", section 3), so a changed verdict is visible in CI (continuous integration: the automatic checks on each pull request) (it already runs as part of the API tests).
5. Fix known failures one per PR, each bumping `VERIFIER_SET_VERSION` and regenerating the report, where the owner agrees the fix stays a change to an existing check (for example KF-5 or KF-8) rather than a new way of checking.
