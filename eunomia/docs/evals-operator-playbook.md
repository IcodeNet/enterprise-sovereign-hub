# Eunomia eval gates - operator playbook (simple English)

Goal
- Explain why eval gates are needed.
- Show how to run them.
- Show what to do for each outcome.

## One-command operator shortcut

Command:

```sh
cd eunomia
pnpm eval:gate
```

What it does:
- Runs a preflight contract probe first (`pnpm eval:preflight`) to verify retrieval fixtures and evaluator/policy JSONL integrity.
- Runs `pnpm eval:run` next.
- Runs `pnpm --filter @eunomia/evals eval:route-review-queues` after offline scoring.
- Then runs `pnpm eval:online`.
- Then runs a strict non-mutating hygiene check (`pnpm eval:online:check`).
- Returns one JSON object with:
  - top-level `gatePassed`
  - `checkStatuses` (boolean status for each gate)
  - `failedChecks` (which gate keys failed)
  - `releaseDecision` (deterministic action + reason + blocking checks + online triage evidence)
  - `releaseDecisionLog` (JSONL evidence path + schema version)
  - `preflight` payload (retrieval-contract probe result)
  - `offline` payload (offline gate result)
  - `reviewQueueRouting` payload (review-queue routing result)
  - `online` payload (online monitor result)
  - `onlineEventsHygiene` payload (strict dry-run sanitizer check)

Reproducing a result:
- `pnpm eval:manifest --check` confirms the gate's inputs (code, data, lockfile, settings) match the committed manifest, and that none of the optional files the gate must not find exists (for example `clients/eunomia/tools.json` or `packages/evals/data/maintenance.json`). The Eunomia pull-request checks run it as the step "Gate manifest is up to date". When it fails after an intended change, run `pnpm eval:manifest` in `eunomia/` and commit `docs/industrialisation/evidence/e07-gate-manifest.json`.
- `pnpm eval:reproduce` runs the gate twice, each from an empty folder and with no `EUNOMIA_`/`LANGFUSE_`/`OPENAI_`/`AZURE_OPENAI_` variables, and fails if the reports differ in anything but times and paths. It refuses to start while one of those optional files exists (for example a stray `packages/evals/data/maintenance.json`, the maintenance switch).
- A plain `pnpm eval:gate` keeps history in `data/*.jsonl`, and the online check reads it back, so repeated local runs are not independent. Details: [industrialisation/16-e07-gate-pinning.md](industrialisation/16-e07-gate-pinning.md).

Decision rule:
- `gatePassed=true` means preflight, offline, review-queue routing, online, and hygiene checks all passed.
- `gatePassed=false` means at least one check failed and release should stop.
- `failedChecks` gives the exact failed gate list in priority order (`preflight`, `offline`, `reviewQueueRouting`, `online`, `onlineEventsHygiene`).
- `releaseDecision.action` is one of: `proceed`, `hold_for_preflight_probe`, `hold_for_offline_regression`, `rollback_release`, `hold_for_online_freeze`, `hold_for_policy_audit_slo`, `repair_online_events`, `hold_for_failed_gate`.
- `releaseDecision.severity` is one of: `info`, `warning`, `critical`.
- `releaseDecision.recommendedCommand` is the next operator command to run for the failing condition.
- `releaseDecision.autoBlockRelease=true` means release should remain blocked until the recommended action is completed and `pnpm eval:gate` returns `proceed`.
- `releaseDecision.onlineReasons` carries the monitor reason strings when the online gate failed.
- `releaseDecision.topGateFailures` carries the top repeated gate-failure kinds from recent online events to speed up triage.
- `releaseDecision.policyAuditReasons` carries policy-audit SLO breach reasons from monitor output.
- `releaseDecision.policyAuditBreach=true` marks that a policy-audit SLO breach was present in the online payload.

Real output excerpt from this repo (this run):

```json
{
  "gatePassed": true,
  "offline": {
    "exitCode": 0,
    "gatePassed": true
  },
  "online": {
    "exitCode": 0,
    "summary": {
      "freezeRecommended": false,
      "rollbackRecommended": false
    }
  }
}
```

Note:
- Event counts and ingestion counts vary by run. Focus release decisions on the gate booleans and `releaseDecision` fields.

## Why this gate is needed

Without eval gates, risky changes can ship by accident.

Two common failures when there is no gate:
1) A route change breaks policy handling for one intent, but manual testing misses it.
2) A drift issue slowly lowers quality in production, and nobody notices until customers report it.

The gate makes release decisions evidence-based, not opinion-based.

## How `pnpm eval:preflight` works (contract probe)

Command:

pnpm eval:preflight

What it checks:

- Product catalog retrieval tool returns a non-empty fixture list.
- FAQ retrieval tool returns citations for a known probe query.
- Review-queue JSONL integrity (`review-queue.jsonl`) and schema shape.
- Review-queue metadata alignment with baseline eval cases (case id, family, risk tier, incident taxonomy, control category, severity).
- Reviewer-decisions JSONL integrity (`reviewer-decisions.jsonl`) and schema shape.
- Reviewer-decision case IDs must map to known baseline eval cases.
- Missing review artifacts are treated as empty (cold-start safe).
- The probe executes the same tool schemas used by the API path (contract sanity check, not external service health).

Output shape:

- `gatePassed`: `true` when all preflight checks pass.
- `probe`: includes `timestamp`, `probeType`, `dataSource`, probe query, and per-check outcomes.
- `runConfigWarnings`: path-override warnings from eval-run config parsing.
- `failures`: list of failed check reasons.

If this fails, release stays blocked until preflight passes.

## How `pnpm eval:run` works (offline gate)

Command:

```sh
cd eunomia
pnpm eval:run
```

What it checks:
- Runs deterministic eval cases.
- Scores four eval families: `retrieval`, `answer`, `tool-use`, `trace`.
- High-risk case evidence is fail-closed:
  - each high-risk result must include numeric `scoreEvidence` keys (`intentScore`, `toolScore`, `replyCoverageScore`, `deterministicClassifierScore`).
  - missing or non-numeric high-risk score evidence fails the offline gate.
- Must-pass critical-case inventory is enforced:
  - `CRITICAL_EVAL_CASE_IDS` defines high-value regression cases that must pass every offline run.
  - `eval:run` output includes `criticalCases.ids`, `criticalCases.failedIds`, and `criticalCases.missingIds` for direct triage.
- Applies gate policy (`minPassRate`, `maxHighRiskFailures`, `minFamilyPassRate`, reviewer calibration agreement threshold).
- Supports offline gate env overrides with validation:
  - `EUNOMIA_MIN_PASS_RATE` (default `1`)
  - `EUNOMIA_MAX_HIGH_RISK_FAILURES` (default `0`)
  - `EUNOMIA_MIN_FAMILY_PASS_RATE` (default `1`)
  - `EUNOMIA_MIN_REVIEWER_CALIBRATION_AGREEMENT_RATE` (default `0.8`)
  - `EUNOMIA_MIN_REVIEWER_CALIBRATION_DECISIONS` (default `3`)
  - invalid values auto-fallback to defaults (`0..1` for rates, integer minimums for counts).
  - `pnpm eval:run` output includes `gatePolicyConfigWarnings` when overrides are ignored.
- Supports eval run path env overrides with validation:
  - `EUNOMIA_REVIEWER_DECISIONS_PATH` (preferred)
  - `EUNOMIA_REVIEW_DECISIONS_PATH` (legacy fallback)
  - `EUNOMIA_ONLINE_EVAL_EVENTS_PATH`
  - `EUNOMIA_REVIEW_QUEUE_PATH`
  - `EUNOMIA_EVAL_RUN_LOG_PATH`
  - `EUNOMIA_EVAL_DASHBOARDS_ARTIFACT_DIR`
  - experiment metadata env overrides:
    - `EUNOMIA_EVAL_EXPERIMENT_ID`
    - `EUNOMIA_EVAL_BASELINE_VERSION`
    - `EUNOMIA_EVAL_CANDIDATE_VERSION`
    - `EUNOMIA_EVAL_DATASET_VERSION`
  - empty-string values auto-fallback to defaults.
  - `pnpm eval:run` output includes `runConfigWarnings` when overrides are invalid/deprecated.
- Writes run artifacts:
  - `data/online-eval-events.jsonl`
  - `data/eval-run-log.jsonl` (`eval-run-log/v7`)
  - inline `scoreConfig` contract (`score-config/v1`) with metric names, thresholds, env bindings, and queue routes
  - `eval:run` defers queue creation (`reviewQueue.status="deferred_to_route_review_queues"`).
  - `pnpm --filter @eunomia/evals eval:route-review-queues` is the queue-writing step.
  - review-queue entries are routed by `review-routing-policy/v1` (taxonomy/risk-based), not raw "failed test => queue" heuristics.
  - queue routing is idempotent for the same run-log source record: existing queue IDs are skipped.
  - `data/eval-report-artifacts/*.json` (`eval-report/v1` via `@icodenet/eval-dashboards`) with explicit `gateThresholds` + `suiteComposition` metadata
  - artifact metadata uses `run.team = "Northstar"` as the canonical dashboard team key.
  - if artifact write fails, `eval:run` still returns gate outcome and includes `evalDashboardsArtifactWarning` for triage.
  - `eval:gate` fail-closes when artifact parity cannot be proven (`artifactParity.passed=false`), including missing file, malformed JSON, missing `metadata.gatePassed`, or mismatch against offline `gatePassed`.
  - generate dashboard output with `pnpm eval:dashboards:report`
  - enforce dashboard-aligned pass-rate + zero-critical gates with `pnpm eval:dashboards:check`
  - optional report output override: `EUNOMIA_EVAL_DASHBOARDS_REPORT_DIR`
  - run-log records now include classifier diagnostics (`classifier`, `degradationReason`, `classifierUsage`) plus question-analysis dimensions (`journeyStep`, `expectedToolUse`, `clientContextFit`) per case, reviewer-calibration agreement metrics with rubric-level cohorts by eval family/risk tier plus reviewer-note rubric signals, and experiment metadata (`experimentId`, `baselineVersion`, `candidateVersion`, `datasetVersion`).
  - reviewer-note rubric tags supported: `clarity:pass|fail|flag`, `groundedness:pass|fail|flag`, `policy_compliance:pass|fail|flag`.

Decision field:
- `gatePassed: true` means the offline gate passed for this run.

## How `pnpm eval:online` works (live monitor)

Command:

```sh
cd eunomia
pnpm eval:online
```

What it checks:
- Reads recent events from `data/online-eval-events.jsonl`.
- Computes window health (`windowPassRate`, `windowHighRiskFailures`, `consecutiveGateFailures`).
- Computes classifier drift health (`classifierSignals.primaryAttemptRate`, `fallbackRate`, `degradedRate`, `circuitOpenRate`).
- Computes reviewer calibration drift health (`reviewerSignals.agreementRate`, `rubricUnscoredRate`, `policyComplianceFailRate`).
- Emits `calibrationWarning` when non-accepted reviewer outcomes drift above the configured threshold after minimum decision volume.
- Computes gate-failure trend telemetry (`gateFailureSignals.topFailures`) and score analytics rollups (`scoreAnalytics` by incident taxonomy and control category) from recent online events.
- Decides if `freezeRecommended` or `rollbackRecommended` should be true.
- Emits split signal groups:
  - `liveSignals` for diagnostics (`classifierSignals`, `reviewerSignals`, `gateFailureSignals`, `scoreAnalytics`).
  - `releaseSignals` for release-routing decisions (`freezeRecommended`, `rollbackRecommended`, `reasons`, and window counters).
- Emits `onlineAutomation` for deterministic automation routing (`action`, `reason`, `severity`, `autoBlockRelease`, `recommendedCommand`).
- Emits `revalidationTriggers.active` when metrics are close to risk-appetite breach thresholds so operators can force targeted revalidation before an automatic freeze/rollback point.
- Keeps `summary` for compatibility while downstream parsers migrate.
- Reports policy-audit SLO status in `policyAuditSlo`.
- Supports monitor path env overrides with validation:
  - `EUNOMIA_ONLINE_EVAL_EVENTS_PATH`
  - `EUNOMIA_POLICY_AUDIT_PATH`
  - `EUNOMIA_ONLINE_AUTOMATION_DECISIONS_PATH`
  - empty-string values auto-fallback to defaults.
  - `pnpm eval:online` output includes `monitorConfigWarnings` when overrides are invalid.
- Appends one automation decision JSONL record per run:
  - default path `data/online-automation-decisions.jsonl`
  - schema `online-automation-log/v1`

Reviewer-signal threshold knobs:
- `EUNOMIA_ONLINE_MIN_REVIEWER_COMPARABLE_DECISIONS` (default `3`)
- `EUNOMIA_ONLINE_MIN_REVIEWER_AGREEMENT_RATE` (default `0.8`)
- `EUNOMIA_ONLINE_MIN_RUBRIC_SCORED_DECISIONS` (default `3`)
- `EUNOMIA_ONLINE_MAX_RUBRIC_UNSCORED_RATE` (default `0.4`)
- `EUNOMIA_ONLINE_MIN_POLICY_COMPLIANCE_SCORED` (default `3`)
- `EUNOMIA_ONLINE_MAX_POLICY_COMPLIANCE_FAIL_RATE` (default `0.2`)
- `EUNOMIA_ONLINE_MIN_CALIBRATION_WARNING_DECISIONS` (default `5`)
- `EUNOMIA_ONLINE_MAX_CALIBRATION_WARNING_NON_ACCEPTED_RATE` (default `0.35`)
- invalid or out-of-range values auto-fallback to defaults (`0..1` for rates; integer counts with per-field minimums).
- `pnpm eval:online` output includes `policyConfigWarnings` when overrides are ignored.
- Revalidation trigger knobs:
  - `EUNOMIA_ONLINE_REVALIDATION_RATE_BUFFER` (default `0.03`)
  - `EUNOMIA_ONLINE_REVALIDATION_COUNT_BUFFER` (default `1`)

Policy-audit SLO knobs:
- `EUNOMIA_POLICY_AUDIT_MAX_ISSUES` (default `0`)
- `EUNOMIA_POLICY_AUDIT_REQUIRE_FILE` (default `false`)
- `EUNOMIA_POLICY_AUDIT_SLO_ENFORCED` (default `false`)
- invalid values auto-fallback to defaults (`max issues` non-negative, booleans must be `true`/`false`).
- `pnpm eval:online` output includes `policyAuditSloConfigWarnings` when policy-audit SLO overrides are ignored.

Important note:
- This monitor fails closed when malformed lines exist in `online-eval-events.jsonl`.
- In that case `ingestion.invalidLineCount > 0`, `freezeRecommended` is forced true, and the command exits non-zero until the file is sanitized/repaired.

## What to do for each outcome

1) `gatePassed=false`
- Do not ship.
- Read `results` and `gateFailures` from `eval:run` output.
- Fix failing cases.
- Run `pnpm eval:run` again.

2) `freezeRecommended=true`
- Pause rollout.
- Investigate drift signals and recent changes.
- Keep current version running while triage is in progress.

3) `rollbackRecommended=true`
- Roll back to the last known-good release.
- Open an incident and record the reason.
- Re-run evals on the candidate fix before re-release.

4) policy-audit SLO breach (`policyAuditSlo.summary.breached=true`)
- Treat as control-plane health failure.
- If `EUNOMIA_POLICY_AUDIT_SLO_ENFORCED=true`, treat this as a hard gate fail.
- Fix audit persistence or verification issues before promotion.

## Real output excerpt from this repo (this run)

Offline run (`pnpm eval:run`) key fields:

```json
{
  "summary": {
    "total": 8,
    "passed": 8,
    "failed": 0,
    "passRate": 1,
    "highRiskFailures": 0
  },
  "gatePassed": true,
  "runLog": {
    "path": "./data/eval-run-log.jsonl",
    "schemaVersion": "eval-run-log/v7"
  }
}
```

Online monitor (`pnpm eval:online`) key fields:

```json
{
  "onlineAutomation": {
    "action": "proceed_monitoring",
    "autoBlockRelease": false
  },
  "summary": {
    "windowPassRate": 1,
    "freezeRecommended": false,
    "rollbackRecommended": false
  },
  "policyAuditSlo": {
    "summary": {
      "breached": false
    }
  }
}
```

Plain-English reading:
- The offline gate passed.
- The live monitor sees no freeze or rollback condition.
- Policy-audit SLO is healthy for this run.

## Common failure and fix

Failure:
- `pnpm eval:online` shows very low `consideredEvents` or unexpected parsing warnings.

Fix:
1) Run `pnpm eval:run` first to append a fresh event.
2) Re-run `pnpm eval:online`.
3) If warnings persist, inspect and clean malformed historical lines in `data/online-eval-events.jsonl`.
4) Use the sanitizer command to keep only valid lines:

```sh
cd eunomia
pnpm eval:online:sanitize
```

Optional guardrail checks:
- Preview changes without writing: `pnpm eval:online:sanitize --dry-run`
- Fail fast when malformed lines exist (no rewrite): `pnpm eval:online:check`

Release decision log override:
- `EUNOMIA_RELEASE_DECISIONS_PATH` changes where `pnpm eval:gate` appends release decisions.
- Default path: `data/release-decisions.jsonl` (`release-decision-log/v2`).

## Quick command bundle

```sh
cd eunomia
pnpm typecheck && pnpm test && pnpm eval:gate
```
