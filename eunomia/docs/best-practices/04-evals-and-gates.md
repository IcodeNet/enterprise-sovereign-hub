# 04. Evals and release gates

## Vocabulary and structure `[EXT]`

Source: Anthropic, "Demystifying evals for AI agents" (https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents).
- **Task** (test case): one input with success criteria. **Trial**: one attempt; run several because outputs vary. **Grader**: logic scoring part of the performance. **Transcript/trace**: the full record. **Outcome**: the final state, which is not the same as what the agent says. **Harness**: the infrastructure that runs evals. **Suite**: tasks sharing a goal.
- Three grader types: code-based, model-based, human.
- **Capability evals** start with a low pass rate; **regression evals** sit near 100% and protect against backsliding. High-passing capability evals graduate into regression suites.
- Conversational agents: combine an end-state check, transcript constraints and an LLM rubric; LLM rubrics must be calibrated against expert human judgment.

## Eval families `[PRACTICE]`

Retrieval, answer, tool use, trace; plus safety and operational. Use deterministic graders wherever an exact check exists and an LLM judge only where rules cannot decide. Beware judge grade inflation and self-evaluation bias. Example: the FSCS grounding grader (08) is pure code; figures written in words are left to a later judge.

## Dataset standards `[PRACTICE]`

- Row: `id`, `input`, `expected_output`, `metadata` with kind, severity, rationale, provenance (source, added by, reason), lifecycle (status, since). Example: `packages/evals/data/datasets/fscs-grounding.jsonl`.
- Provenance source values: synthetic, labelled-synthetic, production-review, incident, regression. A failure a customer saw is an `incident`.
- Datasets are versioned with a changelog and validated by schema on every run.
- A held-out flag and a `phrasing` tag, so generalisation is measured, not memorised.
- Rubric text and dataset rows must not share wording (leak check).
- Public eval data can be gamed; keep a private held-out set for gates.
- **Cover every data shape, not only every question.** Five FSCS cases once all used one customer, who had no banking group over the limit, so the per-group logic was never exercised. List the shapes the data can take (within limit, over limit at one group, joint, single account) and give each at least one case.
- **Datasets live in version control.** An ignore rule once kept the FSCS dataset out of git; run records pointed at a dataset hash nobody else could reproduce.

## Graders for figures `[PRACTICE]`

- Check more than "is the figure in the evidence?". A reply can quote only true figures and still mislead by leaving out what a figure belongs to. Example: "£30,000 is uncovered" is grounded, but useless without "at Northfield Bank".
- An attribution check: the figure and its owner (a banking group, an account) must appear close together; in Eunomia, in the same sentence or the one before. Code cannot follow every "there" or "this amount"; meaning across a whole reply is a job for a calibrated judge.
- **Changing a grader after seeing results is a risk:** it can quietly tune the eval until it passes. Guard: read every failure by hand first, and before adopting the change re-grade the saved red run to confirm it still fails clearly. Record both numbers.

## Failure becomes an eval (the Eunomia loop)

1. See the failure (e.g. the £85,000 FSCS reply). 2. Write the eval and watch it fail on the pre-fix code (red). 3. Fix. 4. Watch it pass (green). 5. Keep it as a regression guard. Run several trials, because one passing trial can be luck.

## Production feedback loop `[PRACTICE]`

Sample live traces, score them, send divergences to a review queue, and promote reviewed traces into datasets with a version bump and changelog entry. `[EXT]` Anthropic: combine evals with production monitoring. Build this after the first gate exists.

## Release gate design (to tune)

Per suite, zero tolerance on critical. Floors are proposals, tuned from measured data: compliance critical 100%, refusal 100%, grounding (figures in evidence) 100%, no-stalling 100%, routing accuracy and tone with measured floors, backend degradation critical 100%. Judge calibration is a gate, not only a report.

## Tooling

- Eunomia uses the npm package `@icodenet/eval-dashboards` (0.11.0 since 2026-12-15; 0.10.0 from 2026-11-02) for reports, gates and history (`eval-report/v1` artifacts, suite gates, baselines, waivers). It accepts row provenance `incident` and suite `riskArea: groundedness`.
- **Use the gate's own names, and check they are enforced.** The upgrade found a suite threshold named `maxHighRiskFailures`: never a name the tool knew, so that gate enforced nothing, silently, until 0.10.0 began rejecting unknown names. Lesson: after writing a gate, make a run that must fail and confirm it is blocked.
- **Severity means failure severity.** `--zero-critical` counts every row marked `critical`, passed or not; a passing row must carry `severity: none`. Marking every row of a critical suite as critical blocked a run in which every trial passed.
- **FSCS gate:** `pnpm --filter @eunomia/evals eval:fscs-gate` runs the three-model panel, writes one report per model, and runs `eval-dashboards check --zero-critical` on that run (any failed trial blocks). `eval:fscs-gate-red` withholds the protection limit, joint-account and banking-group evidence and passes only if the gate blocks the run for every model: a standing test that the eval and gate can still see the original failure.
- **Keep "the machine failed" apart from "the model was wrong".** In the first full three-model gate run, 2 of 4 failures were replies that took longer than the 120-second limit, reported exactly like wrong answers. The runner now retries a trial once on a timeout or a refused connection, and labels a repeat `infra_error`. It still blocks (an incomplete run is never a pass), but the verdict reads "2 answer failures, 2 infra errors", so the fix is obvious. Other errors are not retried: a retry could hide a real bug. Verified by forcing a 1 ms timeout: 8 of 8 trials became `infra_error` and the gate blocked.
- **Check the gate's counts against the raw results.** `eval-dashboards check` judges only the newest report in a folder and treats the rest as history. With three models' reports in one folder, only one model was gated: the gate said 5 critical failures when the run had 6. One folder per model, one verdict each, block if any is blocked; the deliberate red run must be blocked for every model.
- **Measure prompt changes on everything.** A tighter composer wording meant to fix one question fixed nothing there and coincided with a new failure on another question (a garbled £157,50.00). It was reverted. Prompt changes are shared by every answer, so they get the full panel run, not only the target case.
