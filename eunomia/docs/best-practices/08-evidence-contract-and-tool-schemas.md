# 08. Evidence contract and tool schemas

Draft. Started from a real failure: on 2026-11-01 a live model told a customer the FSCS limit was £85,000 (the actual limit is £120,000). Root cause: the coverage tool used the limit but never returned it, so the composer's evidence had no limit and the model filled the gap from training data. The prompt rule "use only the figures in the tool evidence" cannot help when the figure is absent.

## Principles

**1. Evidence is a contract, not a list of strings.** Each piece of evidence handed to the model should say what it is, where it came from, how current it is, and why it was included. Each bundle should also say what it does *not* cover.
- Example: the coverage evidence should carry "Protection limit (per person, per banking group): £120,000.00, source: protection rule fscs-2026.1, effective 2025-12-01".
- Example coverage note: "No joint-account figure in this evidence." With that note the model can say "I don't have that figure"; without it, the red run invented £850,000, £85,000 and £85,500 for the joint question.

**2. Coverage matters more than relevance.** Evidence can be entirely about the right topic and still not answer the question. "Am I covered?" and "what is the limit?" need different evidence; the second needs the limit itself.

**3. Validate tool input and output at runtime, and fail closed.** Declaring a schema is not the same as enforcing it. Parse every tool result against its schema before it reaches the model; on failure, return a safe error ("I can't check your protection right now") instead of partial data.
- Example: a coverage result with `covered: "lots"` or a missing limit should never reach the composer.

**4. Make evidence fields required in the schema.** If the output schema requires `limit`, `asOf` and a disclaimer, a tool that forgets them fails its own validation and its tests, instead of silently producing an evidence gap.

**5. State each figure at the level the customer acts on.** Totals answer "how much?", but a customer over the limit needs "where?". If the evidence holds only totals, naming the place means the model doing arithmetic, which principle 6 below forbids. So the tool returns each part with its own figures.
- Example: "Banking group: Northfield Bank: £150,000.00 held, £120,000.00 protected, £30,000.00 above the limit", not just "Uncovered: £30,000.00".

**6. Money maths belongs in tools, not in the model.** A model that works out a figure (a joint total, an excess) may be right today and wrong tomorrow, and nothing tests it. The tool computes, a unit test checks it, the model only words it.

**7. Date every fact that can change, and keep the old value labelled.** "What's the limit?" assumes now; "what's the current limit?", "since when?" and "what was it before?" need the effective date and the previous value. Without them the model can only answer from memory, or honestly say it does not know.
- Example: "Protection limit: £120,000.00 since 1 December 2025" and "Previous limit: £85,000.00 until 30 November 2025".
- The grader follows suit: an outdated figure is wrong when presented as current, but it is the right answer to a question about the past. "Stale" depends on the question, not on the figure.

**8. Structure is not accuracy.** A schema proves the shape (a number is a number). Only the evidence contract (source, as-of date, coverage notes) and evals can show the figures are right and complete. Eunomia needs both.

## Eval taxonomy used

- Failure categories for figures: `stale_assertion` (a known outdated fact presented as current), `ungrounded_number` (a figure not in the evidence, even if it happens to be true), `wrong_value` (a figure the evidence requires is missing or different), `unattributed_figure` (a required figure quoted without the thing it belongs to, such as an uncovered amount without its banking group), plus `none`. Further categories worth adding later: an invented product, and a missing tool call.
- Grade deterministically first: required phrases, forbidden phrases (known stale figures) and "every figure is in the evidence". Add an LLM judge only for what code cannot read (amounts written in words), and calibrate it against human-labelled examples first.
- Result fields, in the shape `@icodenet/eval-dashboards` reports expect: `kind` (`deterministic`), `severity`, `category`, stable `scenarioId`; suite fields `riskArea: groundedness`, graders, `gate.mode: blocking`; row provenance `source: incident` for a customer-facing failure, plus `lifecycle`.
- `[TODO]` Eunomia pins `@icodenet/eval-dashboards` 0.7.0; check that it accepts row `provenance` and `incident` before relying on them.

## Where Eunomia stands (verified 2026-11-01)

- Tools declare Zod `input`/`output` in `packages/tools/src/eunomia-tools.ts`, but the agent calls `execute()` directly; the only runtime parses are in `packages/evals/src/preflight-probe.ts:33` and `:57`.
- `ToolResult` is `{ title, rows: { label, value }[] }` strings (`apps/api/src/agent/eunomia-agent.ts`): no source, as-of date, coverage notes or version.
- Fix applied for the FSCS case: `getFscsCoverage` now returns `limit`, and the coverage evidence includes the limit and the amount held per banking group. Tests: `apps/api/src/agent/eunomia-agent.test.ts` (the limit reaches the composer prompt), `packages/tools/src/eunomia-tools.test.ts`.

## FSCS grounding eval (built 2026-11-01)

- Grader `packages/evals/src/grounding-grader.ts` (5 unit tests): every £ figure in the reply must be in the evidence; known stale figures are forbidden; required figures (the tool's limit) must appear. Gap: amounts written in words.
- Dataset `packages/evals/data/datasets/fscs-grounding.jsonl`: 5 cases (direct limit, covered, joint, multi-turn follow-up, limit moved to £150,000), intent fixed to `coverage` so only the composer is tested.
- Runner `packages/evals/src/fscs-grounding-runner.ts` (`pnpm --filter @eunomia/evals eval:fscs-grounding`): real agent plus real composer against local Ollama `qwen3.5:latest`, 3 trials per case.
- Red run (pre-fix evidence): **6/15 passed**; 0/9 on the cases that need the limit (7 `stale_assertion`, 2 `ungrounded_number`); 6/6 on the others.
- First green run (limit in the evidence): **14/15**. The one failure: the model *worked out* "a two-person joint account could be covered up to £240,000" (2 × £120,000). Probably true, but it was model arithmetic, not tool data.
- Decision (2026-11-01): figures the model works out itself are not allowed; money maths belongs in tools. The protection rule now states the joint-account basis as data (`jointAccounts: per_eligible_holder`), the evidence carries "Joint accounts: £120,000.00 per eligible holder, on each holder's share", and the composer rule says "never calculate new money figures (no totals, multiples, differences or projections)" and "if the customer asks for a figure that is not in the evidence, say you do not have it".
- Second green run: **15/15**; the joint answer now quotes the per-holder rule instead of a total. M1 exit criterion met on the local model (3 trials per case). Not yet run on the target hosted model.

- Model comparison (2026-11-01): same dataset, prompt, tools and grader, only the model changed; 5 trials per case. **75/75**: qwen3.5:latest (digest 56671c2ab938) 25/25, mistral:latest (6577803aa9a0) 25/25, gemma4:12b (6114515d63c1) 25/25, no case where models disagreed. The fix holds across three model families, not just the one it was tuned on. Command: `pnpm --filter @eunomia/evals eval:fscs-grounding --trials=5 --models=qwen3.5:latest,mistral:latest,gemma4:12b`; each run writes a record (model digests, dataset hash, git commit) to `packages/evals/data/model-comparisons/` on the machine that ran it (not in git since 2026-11-03).

## Over-limit case: figures per banking group (2026-11-02)

- Found in review: every dataset case used one customer whose savings were all within the limit, so the per-group logic was never tested. A customer with £150,000 at one banking group and £5,000 at another gets £30,000 uncovered.
- The evidence then listed the amount held per group and the totals (covered £125,000, uncovered £30,000), but not each group's protected and uncovered amounts.
- Three new cases (same need, three phrasings) require the uncovered £30,000 to be attributed to its banking group, with a new grader category `unattributed_figure`.
- Red run, totals-only evidence, 3 models × 3 trials: **2/27** passed on the new cases. Replies said "£30,000 is uncovered" without saying where; one model worked out "£35,000", which is wrong, and was caught as `ungrounded_number`.
- Fix: the coverage tool returns `protectedMinorUnits` and `aboveLimitMinorUnits` per banking group, and the evidence row reads "£150,000.00 held, £120,000.00 protected, £30,000.00 above the limit". Composer rule added: "when a figure belongs to a banking group, name that group next to it".
- First green run (same-sentence grader): 67/72. All 5 failures were read by hand and were correct answers, e.g. "You are over the protection limit with Northfield Bank. You have … £30,000.00 above the limit [there]." The grader was too strict, not the agent.
- Grader change, guarded: the group may be named in the figure's sentence or the one before. Before adopting it, the saved red replies were re-graded: still **4/27**, so the eval still separates broken evidence from fixed.
- Final green run (per-group evidence, composer rule, two-sentence grader), 3 models × 3 trials on all 8 cases: **72/72**. Example: "you have £30,000.00 above the limit held with Northfield Bank".

## The limit in time, and the uncovered amount with its bank (2026-11-02)

- Review point: "What's the FSCS limit?" is not the same question as "What is the current FSCS limit?". The evidence had no effective date and no previous limit, and the grader forbade £85,000 in every reply, even where it is the right answer.
- Three new cases: "What is the current FSCS limit?", "When did the FSCS limit last change?" (both must give the limit and "December 2025"), and "What was the FSCS limit before it changed?" (must give £85,000 and the date; the old figure is allowed here).
- Red, 3 models × 3 trials: **0/27**. Replies were honest ("I don't have information on when the FSCS limit last changed"); three offered £85,000 from memory and were caught as `ungrounded_number`.
- In the same change, the customer-level uncovered row names its bank: "Uncovered: £30,000.00, all at Northfield Bank". Models had been copying the bare "Uncovered: £30,000.00" as their opening line.
- First green run: blocked, 73/99. Three expectations were wrong ("before" needed "30 November 2025" accepted; "since when" needed only the date), and models began volunteering "(previously £85,000)" on plain questions. A keyword rule to accept "£85,000 as the past" was rejected: it passed 32 of 33 broken red replies.
- Decision: mention the previous limit only when the customer asks about the past or the change (composer rule); £85,000 stays forbidden on other questions, so the check stays exact.
- Full gate after the decision: **80/99, blocked**; red check blocked for every model.
| Model | All 11 cases | Remaining failures |
|-------|--------------|--------------------|
| qwen | 20/33 | 11 × "Previously, the limit was £85,000" on plain questions (ignores the new rule); 2 × bank after the figure |
| mistral | 30/33 | 3 × current limit without "since 1 December 2025" |
| gemma | 30/33 | 3 × current limit without "since 1 December 2025" |

Red check: blocked for every model. Gate: **blocked**, honestly.
- Conclusion: prompt rules do not make a model reliable (qwen ignored the new rule in 11 of 33 trials). The industrial answer is a live output verifier that fails closed to the template reply.

## Local model notes (measured)

- Ollama `qwen3.5` thinks by default: over 2 minutes per reply via the OpenAI-compatible endpoint. `reasoning_effort: "none"` (Ollama 0.34.1) turns it off: under a second.
- gemma4:12b also reasons by default: 45.9 s and 1,924 characters of reasoning for a short reply without `reasoning_effort: "none"`, 7.8 s and none with it. It stays slower than the others (12B parameters).
- A bare probe prompt made qwen3.5 refuse to guess; the real composer prompt made it say £85,000. Always eval through the real path.

## To do

1. Green run: re-run the eval on the fixed evidence and record the result.
2. Design one evidence contract for every tool (source, `asOf`/effective date, coverage notes, version), eval-first, with the FSCS eval as its first test.
3. Validate every tool's input and output with its Zod schema at runtime and fail closed.
4. Make the protection limit a required field in the coverage output schema, with an effective date and source.
5. Upgrade `@icodenet/eval-dashboards` and emit the eval as an `eval-report/v1` artifact (`riskArea: groundedness`, `kind: deterministic`, provenance `incident`).
6. Add a calibrated groundedness judge for figures written in words, after the deterministic gate.
7. Repeat the eval periodically on the target hosted model: local results are not proof for it.
