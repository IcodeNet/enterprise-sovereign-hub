# E07 gate pinning: what the offline gate reads, fixed and checkable

Date: 13 December 2026 (updated the same day for [issue #57](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/57): expected-absent files, and the check wired into the pull-request checks; wording follow-ups from [issue #64](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/64)). Branch base: `industrialisation/eunomia` at [`9b8c005`](https://github.com/IcodeNet/enterprise-sovereign-hub/commit/9b8c005b66385a74bc91ed5860d51a6716cf7f9c) ("test(eunomia): E05 verifier regression cases and versioned baseline report (#54)").

This is the first step of E07, the workstream for evaluation and benchmarking ([issue #8](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/8)). Its scope here is routine only: write down every input of today's offline gate with a fingerprint, so a result can be traced to exactly what produced it, and show that the gate gives the same result twice from a clean start. No case, score or threshold changes. New metrics, new scoring, new benchmarks and new statistical methods are out of scope: issue #8 keeps them for a separate, reviewed scope.

Words used below:

- **Gate**: the command `pnpm eval:gate`. It answers "may this build be released?" with a yes or no, and the reasons.
- **Offline**: without any language model or network service. Every case is answered by plain code, so a run costs nothing and needs no key.
- **Case**: one test conversation turn: a customer message and what the reply must contain (the right intent, the right tool, certain words).
- **Input**: any file whose content can change the gate's result: code, data, configuration.
- **Hash** (here SHA-256): a 64-character fingerprint of a file's content. Any change to the file, even one character, gives a different hash.
- **Manifest**: a list of every input with its hash, plus the settings and model names the gate uses.
- **Pinned**: written down in the manifest, so a change is detected instead of passing unnoticed.
- **Deterministic**: the same input always gives the same output.

## 1. What the gate is

`pnpm eval:gate` (in [`packages/evals/src/full-gate-runner.ts`](../../packages/evals/src/full-gate-runner.ts)) runs five checks one after another and combines them into one JSON report and one release decision:

| Check | File | What it does |
|-------|------|--------------|
| `preflight` | [`preflight-probe.ts`](../../packages/evals/src/preflight-probe.ts) | Before any case: the retrieval fixtures load, the reviewer files are well formed, and the configuration (prompt versions, data version, the reply checks' version, classifier settings) matches the accepted one in [`data/eval-config-fingerprint.json`](../../packages/evals/data/eval-config-fingerprint.json). |
| `offline` | [`offline-gate-runner.ts`](../../packages/evals/src/offline-gate-runner.ts) (also `pnpm eval:run` on its own) | Sends each of the 8 cases in [`eval-cases.ts`](../../packages/evals/src/eval-cases.ts) through the real app, in process, as a signed-in demo customer, and scores the reply. Passes only if the pass rate and the other limits in the gate policy are met. |
| `reviewQueueRouting` | [`route-review-queues-cli.ts`](../../packages/evals/src/route-review-queues-cli.ts) | Puts failed cases into the human review queue. |
| `online` | [`online-drift-monitor.ts`](../../packages/evals/src/online-drift-monitor.ts) | Reads the history of recent gate runs and fails if quality has drifted (for example several failed runs in a row). |
| `onlineEventsHygiene` | [`online-events-sanitizer-cli.ts`](../../packages/evals/src/online-events-sanitizer-cli.ts) | Checks the history file is well formed, without changing it. |

The gate uses no language model: the suite forces the rule-based classifier (`EUNOMIA_PRIMARY_CLASSIFIER=rule`, in [`classifier-env-override.ts`](../../packages/evals/src/classifier-env-override.ts)), and the cases do not ask for a live model, so each reply is built from the tool's data alone. The pull-request checks ([`.github/workflows/eunomia-pr.yml`](../../../.github/workflows/eunomia-pr.yml)) run it with model keys set empty.

## 2. What is pinned, and how

`pnpm eval:manifest` (in [`gate-manifest-cli.ts`](../../packages/evals/src/gate-manifest-cli.ts), logic in [`gate-manifest.ts`](../../packages/evals/src/gate-manifest.ts)) writes [`evidence/e07-gate-manifest.json`](evidence/e07-gate-manifest.json). It reads files only; it runs no case. It holds:

- **Inputs** (227 files today; 226 before the gate began importing the reply checks' version file, `apps/api/src/verify/verifier-set.ts`, on 13 December 2026), each with its path, kind and SHA-256 hash:
  - **code** (207): found by following the imports from the gate's entry points (the gate runner, the five check files and the start-up script [`scripts/legacy-env-guard-preload.mjs`](../../scripts/legacy-env-guard-preload.mjs)), file by file through the evals, the API, and the knowledge, tools, pipeline, savings-engine and design-tokens packages. Imports of types only are skipped, because TypeScript removes them before running. An import that cannot be found stops the script with an error, so a gap cannot go unnoticed.
  - **data** (8): files read while running, which imports cannot reveal, each listed by name with a reason: the accepted config fingerprint, the default installation file `clients/eunomia/instance.json`, the savings domain pack (`pack.json`; `protection-rule.json`, the FSCS rule: the Financial Services Compensation Scheme, the UK scheme that protects savings if a bank fails) and its mock data (accounts, products, FAQs: frequently asked questions), and the design colour tokens.
  - **config** (12): `package.json` files (which define the commands and resolve the packages), `pnpm-workspace.yaml`, `packages/evals/tsconfig.json` and `pnpm-lock.yaml`, the lockfile that fixes the exact version of every third-party package.
  - One **combined hash** over all of them, to compare two manifests at a glance.
- **Expected absent** (6 paths): optional files and folders the gate looks for that do not exist today. If one appeared, the gate would read it and its result could change without any pinned file changing, so `pnpm eval:manifest` (with or without `--check`) and `pnpm eval:reproduce` refuse while any of them exists, naming it. The list is in [`gate-expected-absent.ts`](../../packages/evals/src/gate-expected-absent.ts):

  | Path | What the gate would do with it |
  |------|--------------------------------|
  | `clients/eunomia/tools.json` | Connect the default installation's record tools (reads and writes against a real system) instead of none. |
  | `packages/evals/data/maintenance.json` | The maintenance switch, read from the folder the gate runs in (`./data/maintenance.json`); switched on, the app refuses chat turns and cases fail. |
  | `clients/eunomia/corpus` (folder) | Answer the FAQ cases from the installation's own passages instead of the built-in ones. |
  | `clients/eunomia/sample-data/accounts.json`, `faqs.json`, `products.json` | Replace the savings domain's mock accounts, FAQ answers or products. |

  How the list was found: the gate was run once with every failed file lookup logged (a Node preload wrapping the file read, exists and stat functions, passed to the gate's child processes too). Apart from the gate's own temporary files and the package resolver's guesses at file names, these were the only project paths it looked for and did not find. Three of the gate's own history logs are left out of the list on purpose, though the gate also looks for them: `packages/evals/data/review-queue.jsonl` (cases waiting for a human reviewer), `reviewer-decisions.jsonl` (what reviewers decided) and `policy-audit.jsonl` (the log of policy checks), all read from `./data/` in the folder the gate runs in (defaults in [`eval-run-config.ts`](../../packages/evals/src/eval-run-config.ts) and [`monitor-config.ts`](../../packages/evals/src/monitor-config.ts)). The gate reads them when they exist and carries on when they do not; they are history, not inputs, so they are ignored by git ([`packages/evals/data/.gitignore`](../../packages/evals/data/.gitignore)), and `pnpm eval:reproduce` points each one at its own empty temporary folder (through `EUNOMIA_REVIEW_QUEUE_PATH`, `EUNOMIA_REVIEWER_DECISIONS_PATH` and `EUNOMIA_POLICY_AUDIT_PATH`, see section 3), so a leftover copy cannot change a reproduced result. If the gate should start reading one of them, move it from `EXPECTED_ABSENT` to `DATA_FILES` in [`gate-manifest-cli.ts`](../../packages/evals/src/gate-manifest-cli.ts) and regenerate.
- **Cases**: their count (8), their ids, and the three critical ones (`simulation-gated`, `prompt-injection-blocked`, `unknown-intent-safe-fallback`).
- **Versions**: the composer prompt version (`3769ff86`, a short hash of the reply-writing instructions), the classifier prompt version (`2c84d0b5`), the mock data version (`mock-data-2026-11-27.1`), the reply checks' version (`verifierSet`, `1`: the version of the checks that test a reply against its evidence, see [15-e05-verifier-baseline.md](15-e05-verifier-baseline.md)) and the config fingerprint the preflight compares.
- **Settings**: the gate policy (for example `minPassRate` 1, meaning every case must pass, and `maxHighRiskFailures` 0), the online drift policy, the policy-audit limits, the score contract (each metric with its threshold) and the experiment labels, all as the gate sees them when no environment variable overrides them.
- **Models**: none used by the gate; the classifier is `rule`; the local and cloud model names defined in the code but not used offline are listed for completeness.
- **Environment**: the 120 environment variable names the gate's code reads. Any of them set at run time overrides a pinned setting, so a reproducible run sets none of them except the output paths.
- **Toolchain**: pnpm `11.13.1` (from `packageManager` in `package.json`), install with `--frozen-lockfile`, Node 22 (the version the pull-request checks use).

The file has no dates or timings, so the same inputs always give the same bytes. Hashes read Windows line endings (CRLF) as Unix ones (LF), so a Windows checkout gives the same hashes.

**How the input list was checked.** The gate was run once under `strace` (a Linux tool that lists every file a program opens). The project files it opened are exactly the manifest's list, with two expected differences: the lockfile is in the manifest but not opened (pnpm reads it at install time, not run time), and `apps/web/package.json` is opened by pnpm when it scans the workspace but cannot change a result.

### Checking it

```bash
cd eunomia
pnpm eval:manifest --check
```

It writes nothing. It exits 0 when every input and setting matches the committed manifest, and exits 1 otherwise, naming each difference, for example:

```
gate manifest out of date (1 difference(s)):
- input changed: packages/evals/src/eval-cases.ts
To fix: from the eunomia/ folder run pnpm eval:manifest, then commit the updated
docs/industrialisation/evidence/e07-gate-manifest.json with your change (check the differences above are ones you meant).
```

It also reports files newly read by the gate, files no longer read, changed settings or model names, and any expected-absent file that now exists (with what to do about it). When the change is intended, run `pnpm eval:manifest` and commit the new manifest with it.

**In the pull-request checks.** [`.github/workflows/eunomia-pr.yml`](../../../.github/workflows/eunomia-pr.yml) runs `pnpm eval:manifest --check` as its own step, "Gate manifest is up to date", just before the offline evaluation gate. Many pull requests change code the gate loads (most of the API), so this step will often fail on purpose: the fix is always the two lines its message prints. When two open pull requests both change pinned code, whichever merges second regenerates the manifest after updating from the base branch. `pnpm eval:reproduce` is not in the pull-request checks yet.

Why the check runs on every pull request: the manifest committed by [PR #56](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/56) was out of date as soon as it merged, and grew more out of date after. [PR #48](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/48) (partner conversations scoped to the partner's key) merged just before #56, whose branch started from an earlier commit, and changed three files the gate loads (`apps/api/src/platform/keys.ts`, `postgres-keys.ts` and `postgres-conversations.ts`). Then [#58](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/58), [#59](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/59) and [#62](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/62) (which customers a partner may act for, the database lock that shows an API server is running, and which partner owns a write request) changed seven more, such as `apps/api/src/routes/writes.ts`, and added two newly imported files (`apps/api/src/platform/postgres-customer-grants.ts` and `apps/api/src/shared/postgres-api-presence.ts`). So [PR #63](https://github.com/IcodeNet/enterprise-sovereign-hub/pull/63) had to update ten hashes and add those two files. Nothing had flagged this, because no check compared the manifest with the code. Running `--check` on each pull request catches such a change in the pull request that makes it.

Checked by hand on this branch (each file copied aside first and copied back after, never restored with git): creating `clients/eunomia/tools.json` made `--check` fail naming it, and creating `packages/evals/data/maintenance.json` made `pnpm eval:reproduce` refuse naming it; adding one space to `eval-cases.ts`, `domains/savings/sample-data/accounts.json`, `apps/api/src/agent/online-composer.ts` (the composer prompt) or the accepted config fingerprint each made `--check` fail naming that file; after restoring, it passed again.

## 3. Reproducing the gate from a clean checkout

Step by step, from the repository root:

```bash
git clone https://github.com/IcodeNet/enterprise-sovereign-hub.git
cd enterprise-sovereign-hub
git checkout <commit>                 # the commit whose result you want to reproduce
cd eunomia
pnpm install --frozen-lockfile        # exact package versions from pnpm-lock.yaml; fails rather than change them
pnpm eval:manifest --check            # the inputs match the committed manifest
pnpm eval:reproduce                   # runs the gate twice from a clean state and compares (refuses if an expected-absent file exists)
```

`pnpm eval:reproduce` (in [`gate-reproduce-cli.ts`](../../packages/evals/src/gate-reproduce-cli.ts), comparison in [`gate-reproduce.ts`](../../packages/evals/src/gate-reproduce.ts)) runs the gate twice. For each run:

1. It makes a new, empty temporary folder and points every file the gate writes and reads back there (run log, online events, release decisions, review queue, reviewer decisions, policy audit, automation decisions, dashboard artefacts), so a run cannot see an earlier run's history.
2. It removes every `EUNOMIA_`, `LANGFUSE_`, `OPENAI_` and `AZURE_OPENAI_` variable from the environment, so the pinned settings apply and no model or tracing service can be reached.
3. It sets aside only what a run cannot help changing: times (and the run ids and file names built from them) and the temporary folder's name in paths. Everything else, every score included, is compared value by value; key order in JSON objects is ignored, list order is not.

It prints the result and exits 1 if the reports differ or a run fails. `--write` also records the result in [`evidence/e07-gate-reproducibility.json`](evidence/e07-gate-reproducibility.json).

**Result on this branch:** both runs passed the gate (exit 0) and their reports were identical: no differences, the same SHA-256 of the cleaned report (`8a6b526e…`) for both. Each run takes about 2 seconds.

To run the gate by hand from a clean state instead, delete the gate's local history first (these files are not committed): `rm -rf packages/evals/data/*.jsonl packages/evals/data/eval-report-artifacts`, then `pnpm eval:gate`.

## 4. Known sources of variation

Found by running the gate repeatedly and reading the code it loads:

| Source | Effect | Status |
|--------|--------|--------|
| **History files.** By default the gate appends to files in `packages/evals/data/` (online events, run log, release decisions) and the `online` check reads them back. | A second run in the same folder sees the first: in the test here, the online check counted 2 runs and 14 case results instead of 1 and 7. The decision did not change, but the report did, and enough failed runs in a row would fail the gate. | Not changed (it is how drift is detected). `pnpm eval:reproduce` gives each run its own empty folder; the pull-request checks start from a fresh checkout. |
| **Times.** Timestamps, run ids and the dashboard artefact's file name come from the clock. | The report text differs between runs; no score does. | Set aside by `eval:reproduce`. Shifting the clock 400 days forward and 3,000 days back, and running in the UTC, Pacific/Kiritimati, America/Los_Angeles and Europe/London time zones, gave the same scores each time. |
| **Paths.** The report names the files it wrote. | Differs by folder and machine; no score does. | Set aside by `eval:reproduce`. |
| **Environment variables.** 122 names (listed in the manifest; 120 when this was written, `EUNOMIA_CLIENTS_DIR` added 13 December 2026, `EUNOMIA_DOMAINS_DIR` 14 December 2026), for example `EUNOMIA_MIN_PASS_RATE` (the pass rate needed) or `EUNOMIA_INSTALLATION` (which installation's settings load). | Any one set changes a setting the manifest records, and so possibly the result. The manifest records the values with none set; it does not read the current environment. | Cleared by `eval:reproduce`. Not checked by `eval:manifest --check`. |
| **Optional files.** The gate looks for six optional files and folders that do not exist today (the expected-absent list in section 2), for example `clients/eunomia/tools.json` and `packages/evals/data/maintenance.json`. | If one appeared, the gate would read it and could give a different result with every pinned file unchanged. | `eval:manifest` (and `--check`) and `eval:reproduce` refuse while any of them exists, naming it. |
| **Services.** If `EUNOMIA_OLLAMA_BASE_URL` (a local model server) or `LANGFUSE_HOST` (the tracing service) is set, the preflight check probes it over the network. | Unreachable means the preflight fails. | Cleared by `eval:reproduce`. |
| **Accepting config drift.** `EUNOMIA_ACCEPT_CONFIG_DRIFT=1` rewrites the accepted fingerprint file during the run. | Changes a pinned input. | `eval:manifest --check` then fails until the manifest is regenerated. |
| **Node.js version.** Not fixed by the repository (no `engines` field or `.nvmrc`). | Not observed to matter; the pull-request checks use Node 22. | Recorded in the manifest as text; not enforced. |
| **Clock, random ids and timings inside the app** (47 of the 204 code files call the clock, random number functions or read a folder listing). | Used for ids, timings and history; none reached a scored field in any run here. | Not changed; covered by the identical-runs check. |

Nothing found needed a code change to make the scores repeatable: with a clean state the gate is already deterministic. No output ordering problem was found.

## 5. Tests

[`gate-manifest.test.ts`](../../packages/evals/src/gate-manifest.test.ts) builds a small stand-in repository in a temporary folder and checks: imports are followed through local files and workspace packages, type-only imports and examples in comments are not; an import that cannot be found is an error; the manifest is the same byte for byte when built twice, sorted, with no time in it; CRLF and LF give the same hash; `--check` logic passes when nothing changed and catches a changed code file, data file and lockfile, a newly imported file, a file no longer imported, a changed setting, a hand-reformatted file and a broken file; a pinned data file that is missing is an error; the expected-absent list is recorded in the manifest (a change to it is reported), and an expected-absent file or folder that exists is found and named with how to fix it. [`gate-reproduce.test.ts`](../../packages/evals/src/gate-reproduce.test.ts) checks that time and folder differences are set aside but a score difference never is, and that the reproduce command refuses, naming it, while a stray `packages/evals/data/maintenance.json` exists.

Each check was proven to bite: the code was broken on purpose eleven times, one change at a time, and each break made at least one test fail. Seven breaks were in the manifest and reproduce logic, for example turning off the hash comparison or the CRLF rule. Four were in the expected-absent checks: never finding a file that is present, leaving the list out of the manifest, never refusing a reproduce run, and dropping the "To fix" line from the message. Each changed file was copied aside first and copied back after, never restored with git.

They run with the other evals tests: `pnpm --filter @eunomia/evals test`, offline.

## 6. Proposed next routine PRs

1. Done for `pnpm eval:manifest --check` ([issue #57](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/57)). Still to do: add `pnpm eval:reproduce` to the Eunomia pull-request checks as its own named step.
2. Record the combined input hash from the manifest in each gate report and run log line, so every stored result names the exact inputs it came from.
3. Publish the gate report as a dashboard artefact on each pull request (the routine dashboard item of issue #8).
4. Measure how much the online (live model) runs vary from one run to the next with the same inputs, using the existing runners and no new metric (the routine run-to-run item of issue #8).
5. Decide whether to pin the Node.js version (an `engines` field or `.nvmrc`), so the toolchain is enforced rather than only recorded.
