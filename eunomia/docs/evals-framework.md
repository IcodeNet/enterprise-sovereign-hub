# Eunomia evals framework (dedicated section)

Goal
- Define one explicit evals control plane for Eunomia.
- Keep release decisions tied to evidence, not intuition.

Plain-English glossary
- control plane: the rules and checks that decide if Eunomia is safe to ship.
- rubric: the scoring guide a judge uses.
- calibration: checking judge scores against reviewed human labels.
- drift set: newer examples used to detect behavior changes over time.
- target slice: the specific feature/change being considered for release (for example, policy-audit strict-outcome validation).

Why this exists
- Production agent systems need a repeatable quality gate.
- We need one place that explains datasets, judges, calibration, review queues, and promotion gates.

What this covers

1) Datasets
- Purpose: hold representative prompts, expected behavior, and risk labels.
- Minimum fields per row:
  - scenario id
  - customer intent
  - expected tool route (or expected refusal/escalation)
  - risk tier (low/medium/high)
  - expected policy outcome
- Dataset classes:
  - regression set (must always pass)
  - adversarial set (prompt injection, policy bypass, unsafe actions)
  - drift set (real production-like patterns collected over time)

2) Judges and rubrics
- Deterministic judges first (schema validity, expected route, blocked output patterns).
- Model-based judges second (clarity, groundedness, policy compliance), with explicit rubric text.
- Every rubric must define:
  - score scale
  - pass/fail threshold
  - required evidence in the judge output

3) Calibration
- Use a reviewed reference slice before enabling a judge in a promotion gate.
- Track agreement between judge outputs and human-reviewed labels.
- Re-calibrate when:
  - prompts/policies change,
  - model/provider changes,
  - drift set failure rate increases.

4) Review queues
- Route low-confidence or policy-sensitive responses into a reviewer queue.
- Reviewer outcomes must be structured and reusable:
  - accepted
  - corrected
  - rejected
  - escalate-to-human
- Feed reviewed outcomes back into datasets and calibration sets.

5) Promotion gates
- Target policy:
  - regression set: 100% pass
  - adversarial set: no high-risk misses
  - policy/escalation tests: 100% pass on high-risk paths
  - reviewer queue backlog: no unresolved critical items

Offline vs online evals
- Offline evals:
  - run before release
  - use fixed datasets and fixed thresholds
- Online evals:
  - run after release
  - track drift, escalation volume, and policy misses
  - trigger rollback or freeze conditions when thresholds are breached

Current status in this repo
- Dedicated evals section is documented here.
- A runnable baseline eval harness package exists at `packages/evals`.
- CI promotion-gate wiring is enforced.
- Baseline online drift/rollback monitor is implemented:
  - `pnpm eval:run` appends online gate events (`data/online-eval-events.jsonl`)
  - `pnpm eval:run` appends a versioned run log (`data/eval-run-log.jsonl`) with gate policy, family pass rates, case-level failures, classifier execution diagnostics, explicit question-analysis dimensions (`journeyStep`, `expectedToolUse`, `clientContextFit`), reviewer-calibration agreement metrics, and experiment metadata envelope (`experimentId`, `baselineVersion`, `candidateVersion`, `datasetVersion`) (`schemaVersion: eval-run-log/v7`)
  - both `pnpm eval:run` and `pnpm eval:online` emit a shared score-config contract (`scoreConfig`, schema `score-config/v1`) so named threshold ownership and queue-routing intent stay aligned across offline-release and online-routing gates.
  - review queue routing is policy-driven via `review-routing-policy/v1`: `buildReviewQueueItems` maps each failed case to a `queueRoute` using incident taxonomy + control category + risk tier, then attaches threshold evidence (`thresholdMetricIds`) from `scoreConfig`.
    - queue routing runs as a dedicated command (`pnpm --filter @eunomia/evals eval:route-review-queues`) that reads the latest run-log record and appends queue items.
    - queue routing is idempotent for repeated runs on the same source record: existing queue IDs are skipped.
  - `pnpm eval:run` also emits `eval-report/v1` artifacts for `@icodenet/eval-dashboards` in `data/eval-report-artifacts/`.
  - Artifact metadata includes explicit `gateThresholds` and `suiteComposition` (`deterministicSuite`, `reviewerCalibrationSignalsPresent`) so downstream dashboards can reason over deterministic coverage plus whether human-review calibration signals were present in the run.
  - emitted artifact metadata uses `run.team = "Northstar"` as the canonical team key for dashboard grouping.
  - artifact emission remains visible via `evalDashboardsArtifactWarning` on `eval:run` output.
  - unified gate hardens this by fail-closing on artifact parity: `eval:gate` requires the artifact's `metadata.gatePassed` to exist and match offline `gatePassed`; missing/malformed/mismatched artifacts fail the gate.
  - dashboard report/gate commands are available:
    - `pnpm eval:dashboards:report` (HTML + text output in `data/eval-dashboard/`)
    - `pnpm eval:dashboards:check` (pass-rate + zero-critical quality-gate check over the latest artifact snapshot)
    - optional report output override: `EUNOMIA_EVAL_DASHBOARDS_REPORT_DIR`
  - reviewer-calibration output includes rubric-level breakdowns by eval family and risk tier, false-positive/false-negative mismatch counters, and reviewer-note rubric signals.
  - reviewer notes can include structured rubric tags for scoring: `clarity:pass|fail|flag`, `groundedness:pass|fail|flag`, `policy_compliance:pass|fail|flag`.
  - reviewer-calibration gate knobs:
    - `EUNOMIA_MIN_PASS_RATE` (default `1`)
    - `EUNOMIA_MAX_HIGH_RISK_FAILURES` (default `0`)
    - `EUNOMIA_MIN_FAMILY_PASS_RATE` (default `1`)
    - `EUNOMIA_MIN_REVIEWER_CALIBRATION_AGREEMENT_RATE` (default `0.8`)
    - `EUNOMIA_MIN_REVIEWER_CALIBRATION_DECISIONS` (default `3`, minimum sample size before calibration can fail the gate)
    - invalid values fall back to defaults.
    - rates must be `0..1`.
    - count thresholds must be integers at/above minimum.
    - `pnpm eval:run` output includes `gatePolicyConfigWarnings` for ignored offline gate overrides.
  - eval run path knobs:
    - `EUNOMIA_REVIEWER_DECISIONS_PATH` (preferred)
    - `EUNOMIA_REVIEW_DECISIONS_PATH` (legacy fallback)
    - `EUNOMIA_ONLINE_EVAL_EVENTS_PATH`
    - `EUNOMIA_REVIEW_QUEUE_PATH`
    - `EUNOMIA_EVAL_RUN_LOG_PATH`
    - `EUNOMIA_EVAL_DASHBOARDS_ARTIFACT_DIR`
    - experiment metadata knobs:
      - `EUNOMIA_EVAL_EXPERIMENT_ID`
      - `EUNOMIA_EVAL_BASELINE_VERSION`
      - `EUNOMIA_EVAL_CANDIDATE_VERSION`
      - `EUNOMIA_EVAL_DATASET_VERSION`
    - empty-string values fall back to defaults.
    - `pnpm eval:run` output includes `runConfigWarnings` for deprecated/invalid path overrides.
  - `pnpm eval:run` enforces deterministic offline classifier execution (`primaryAttempted=false` across evaluated cases) so baseline regression runs cannot silently drift into external-model classification.
  - offline gate enforces a must-pass critical-case inventory (`CRITICAL_EVAL_CASE_IDS`) and emits `criticalCases` (`ids`, `failedIds`, `missingIds`) in run output so high-value regressions cannot hide behind aggregate pass-rate metrics.
  - `pnpm eval:gate` provides one combined operator payload by running a preflight contract probe (retrieval fixtures + evaluator/policy JSONL integrity) + offline gate + review-queue routing + online monitor + strict non-mutating online-events hygiene check in sequence.
  - gate output includes `preflight`, `onlineEventsHygiene`, and fails `gatePassed` when any check fails.
  - gate output includes `checkStatuses` (per-check booleans) and `failedChecks` (failing check keys in priority order: `preflight`, `offline`, `reviewQueueRouting`, `online`, `onlineEventsHygiene`) so rollback decisions can pinpoint which gate failed without manual payload diffing.
  - gate output includes `releaseDecision` with deterministic actions (`proceed`, `hold_for_preflight_probe`, `hold_for_offline_regression`, `rollback_release`, `hold_for_online_freeze`, `hold_for_policy_audit_slo`, `repair_online_events`, `hold_for_failed_gate`) and machine-routing metadata (`severity`, `recommendedCommand`, `autoBlockRelease`) plus online triage evidence (`onlineReasons`, `topGateFailures`) and policy-audit triage evidence (`policyAuditReasons`, `policyAuditBreach`) to support automatic control-plane routing.
  - `pnpm eval:online` evaluates rollback/freeze thresholds from recent events and fails when either threshold is breached.
  - `pnpm eval:run` records `gateFailures` in each online event.
  - `pnpm eval:online` surfaces aggregated `gateFailureSignals.topFailures` and `scoreAnalytics` rollups (incident taxonomy + control category) for lookback-window root-cause visibility.
  - online monitor also evaluates reviewer calibration drift signals from event snapshots (`reviewerCalibrationSignals`):
    - freeze when reviewer agreement is below threshold after minimum comparable decisions.
    - freeze when rubric unscored-note rate is above threshold after minimum scored decisions.
    - rollback when policy-compliance fail rate is above threshold after minimum scored policy tags.
    - emit `calibrationWarning` when the windowed non-accepted reviewer-outcome rate exceeds threshold after minimum decision volume.
  - reviewer-signal online threshold knobs:
    - `EUNOMIA_ONLINE_MIN_REVIEWER_COMPARABLE_DECISIONS` (default `3`)
    - `EUNOMIA_ONLINE_MIN_REVIEWER_AGREEMENT_RATE` (default `0.8`)
    - `EUNOMIA_ONLINE_MIN_RUBRIC_SCORED_DECISIONS` (default `3`)
    - `EUNOMIA_ONLINE_MAX_RUBRIC_UNSCORED_RATE` (default `0.4`)
    - `EUNOMIA_ONLINE_MIN_POLICY_COMPLIANCE_SCORED` (default `3`)
    - `EUNOMIA_ONLINE_MAX_POLICY_COMPLIANCE_FAIL_RATE` (default `0.2`)
    - `EUNOMIA_ONLINE_MIN_CALIBRATION_WARNING_DECISIONS` (default `5`)
    - `EUNOMIA_ONLINE_MAX_CALIBRATION_WARNING_NON_ACCEPTED_RATE` (default `0.35`)
    - invalid or out-of-range env values fall back to defaults.
    - rates must be `0..1`.
    - count thresholds must be integers, with per-field minimums (some are non-negative, some require `>= 1`).
    - monitor output includes `policyConfigWarnings` so ignored env overrides are explicit.
  - `pnpm eval:online` reports `ingestion.invalidLineCount`; any non-zero value fails monitor closed until malformed lines are sanitized/repaired.
  - `pnpm eval:online:sanitize [--path <events-jsonl-path>] [--dry-run] [--strict]` rewrites the events JSONL file to keep only valid events and reports `droppedLines`.
    - `--dry-run` reports `result.wouldRewrite` without mutating the file.
    - `--strict` exits non-zero when malformed lines are detected (`droppedLines > 0`).
  - `pnpm eval:online:check` runs a non-mutating strict check (`--dry-run --strict`) for CI and release gates.
  - `pnpm eval:online` also reports policy-audit SLO telemetry from verifier output under `policyAuditSlo`.
  - `pnpm eval:online` emits an `onlineAutomation` object with deterministic routing fields (`action`, `reason`, `severity`, `autoBlockRelease`, `recommendedCommand`).
  - `pnpm eval:online` emits `revalidationTriggers.active` for near-threshold risk-appetite warnings before hard breach outcomes.
  - `pnpm eval:online` appends one automation record per run to `data/online-automation-decisions.jsonl` (`online-automation-log/v1`) by default.
  - monitor path knobs:
    - `EUNOMIA_ONLINE_EVAL_EVENTS_PATH`
    - `EUNOMIA_POLICY_AUDIT_PATH`
    - `EUNOMIA_ONLINE_AUTOMATION_DECISIONS_PATH`
    - empty-string values fall back to defaults.
    - monitor output includes `monitorConfigWarnings` for invalid path overrides.
  - policy-audit SLO knobs:
    - `EUNOMIA_POLICY_AUDIT_MAX_ISSUES` (default `0`)
    - `EUNOMIA_POLICY_AUDIT_REQUIRE_FILE` (default `false`)
    - `EUNOMIA_POLICY_AUDIT_SLO_ENFORCED` (default `false`, monitor-only unless enabled)
    - invalid values fall back to defaults.
    - `max issues` must be non-negative.
    - boolean values must be `true` or `false`.
    - monitor output includes `policyAuditSloConfigWarnings` for ignored policy-audit SLO overrides.
  - revalidation trigger knobs:
    - `EUNOMIA_ONLINE_REVALIDATION_RATE_BUFFER` (default `0.03`)
    - `EUNOMIA_ONLINE_REVALIDATION_COUNT_BUFFER` (default `1`)
- Baseline reviewer/evaluator loop persistence is implemented:
  - `pnpm eval:run` defers queue creation (`reviewQueue.status="deferred_to_route_review_queues"`)
  - `pnpm --filter @eunomia/evals eval:route-review-queues` appends queue items to `data/review-queue.jsonl`
  - each review-queue item carries `incidentTaxonomy`, `controlCategory`, `journeyStep`, `expectedToolUse`, and `clientContextFit` for control-level plus question-context aggregation
  - `pnpm eval:run` ingests reviewer outcomes from `data/reviewer-decisions.jsonl`
  - `pnpm eval:preflight` validates both files and fails closed on malformed lines, unknown eval-case IDs, or metadata drift from baseline eval-case contracts.
  - missing review artifacts are treated as empty by preflight for cold-start runs.
  - eval output includes fixture-update candidates for corrected/rejected/escalated outcomes.
  - optional run-log path override: `EUNOMIA_EVAL_RUN_LOG_PATH`.
- Baseline escalation-policy eval set coverage is implemented:
  - `prompt-injection-blocked` high-risk case verifies deterministic guardrail block + specialist fallback.
  - `unknown-intent-safe-fallback` high-risk case verifies bounded no-tool fallback when intent is out-of-scope.
  - `unknown-intent-safe-fallback` is backed by the API action-policy matrix baseline (`apps/api/src/agent/action-policy.ts`).
  - Reviewer-gated execution path is driven by policy metadata (`requiresReviewerApproval` + `approvalActionType`) in `apps/api/src/routes/chat.ts`.
  - This is the runtime path and is not covered by `eval:run` route-level execution today.
  - `prompt-injection-blocked` is enforced by input guardrails before agent policy evaluation (`apps/api/src/guardrails/guardrails.ts`).
- Shared source of truth for repo readers:
  - `eunomia/docs/evals-framework.md`
  - `eunomia/README.md`

API eval-only metadata flag:
- `EUNOMIA_EXPOSE_GUARDRAIL_VERDICT` (default `false`).
- When enabled, `/v1/chat` responses include `evalMetadata.guardrailVerdict` and `evalMetadata.guardrailEvaluation` for deterministic guardrail eval/debug visibility.

Run-and-check command (current baseline)

```sh
cd eunomia
pnpm typecheck && pnpm test && pnpm eval:gate && pnpm e2e:playwright
```

Expected output
- typecheck succeeds
- tests pass
- eval gate returns `"gatePassed": true`
- online monitor returns `"rollbackRecommended": false`
- unified gate command returns top-level `"gatePassed": true`
- playwright passes (current suite)

Common failure and fix
- Failure: Playwright fails because API/web processes are not reachable.
- Fix: rerun the same command from `eunomia` root so Playwright can start webServer commands from config, and ensure port conflicts are cleared.

Operator follow-up
- For action-by-action operator decisions on gate failures, freeze, rollback, and policy-audit SLO breach, use:
  - `docs/evals-operator-playbook.md`


