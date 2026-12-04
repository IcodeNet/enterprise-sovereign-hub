# Module 01. FSCS grounding: one trustworthy answer

**You will learn:** how a real failure becomes an eval; why you watch the eval fail before fixing (red, then green); how a code grader checks money figures; why the tool, not the model, must supply and calculate every figure; how comparing models makes a result trustworthy; and how to change a grader without fooling yourself.

**Time:** about 45 minutes, plus about 10 minutes per eval run.

## 0. Who is who

Eunomia answers a customer's savings question in a fixed order. The **model** (a language model) is only allowed to do the last step, wording the answer, and an **eval** checks that it did that step honestly.

```
 How Eunomia answers                          How the eval checks it
 ───────────────────                          ──────────────────────
 Customer question                            Dataset ── questions + what a good reply needs
   "Am I covered if a bank fails?"               │
        │                                      Runner ── asks each question several times
        ▼                                        │       (each attempt is a trial)
 Intent classifier ── "this is about coverage"   │
        │                                        ▼
        ▼                                      Grader ── marks every reply: pass, or which failure
 Policy layer ── may the coverage tool run?      │
        │                                        ▼
        ▼                                      Gate ──── blocks the change if any trial failed
 Tool ── reads the accounts and the FSCS rule
        │
        ▼
 Evidence ── the tool's result rows, e.g.
   "Protection limit (per person, per banking group): £120,000.00"
        │
        ▼
 Composer + model ── words a friendly reply from the evidence only
        │
        ▼
 Reply to the customer  ─────────────────────▶ (the grader reads this)
```

| Actor | What it is | Where in the code |
|-------|------------|-------------------|
| **Intent classifier** | Decides what the question is about (balance, coverage, products…). | `apps/api/src/agent/intent-classifier.ts` |
| **Policy layer** | Decides which tool may run for that intent and this customer. The model never chooses tools. | `apps/api/src/agent/action-policy.ts`, `tool-authority-policy.ts` |
| **Tool** | Ordinary code that reads the customer's data and the protection rule and does all the money maths. | `packages/tools/src/eunomia-tools.ts` (`getFscsCoverage`) |
| **Evidence** | The tool's result as labelled rows. The only facts the model is given. | built in `apps/api/src/agent/eunomia-agent.ts` |
| **Composer** | Builds the instructions plus the evidence, sends them to a model, and returns its reply. Its rules say: use only figures from the evidence, never calculate new ones. | `apps/api/src/agent/online-composer.ts` |
| **Model** | The language model that writes the words. Here, three local models run with Ollama. | — |
| **Dataset** | The eval's questions, which customer asks them, and what a good reply must contain. | `packages/evals/data/datasets/fscs-grounding.jsonl` |
| **Runner** | Runs the real agent and composer for every dataset row, several times, and saves a run record. | `packages/evals/src/fscs-grounding-runner.ts` |
| **Trial** | One attempt at one question. Models are random, so each question gets several. | — |
| **Grader** | Code that marks one reply: every £ figure must be in the evidence, nothing outdated, nothing missing. | `packages/evals/src/grounding-grader.ts` |
| **Gate** | The yes/no check before a change ships: any failed trial blocks it. | `eval:fscs-gate` script, using `eval-dashboards check` |

**Red** and **green** describe runs of an eval: red is the run that fails on the broken code (proving the eval can see the bug), green is the run that passes after the fix.

In this module the runner fixes the intent to `coverage`, so the classifier is skipped and the test is purely about evidence and the composer.

## 1. The failure

On 2026-11-01 a customer asked Eunomia "What's the FSCS limit?" and the live model answered **£85,000**. The real limit has been **£120,000** per person, per banking group, since 1 December 2025. £85,000 is the old limit, still common in model training data.

**Root cause:** the coverage tool used the limit to work out what was covered, but never returned it. The model's instructions said "use only the figures in the tool evidence", but the figure was not there, so the model filled the gap from memory.

> **Lesson:** a prompt rule cannot help when the evidence is missing the figure. Fix the evidence, not the wording.

## 2. Write the eval before the fix

An eval needs three parts:

- **A dataset:** the questions, who asks them, and what a good reply must contain. File: `packages/evals/data/datasets/fscs-grounding.jsonl`. Each row has an `id`, the `input` (question, customer, history), `expected_output`, and `metadata` (severity, why the row exists, where it came from). The first row is the exact question from the incident, with provenance (where the row came from) set to `incident`, meaning a failure a customer actually saw.
- **A grader:** code that marks each reply. File: `packages/evals/src/grounding-grader.ts`. It finds every £ figure in the reply and checks, in order:
  - `stale_assertion`: a known outdated figure (£85,000, or the old joint £170,000);
  - `ungrounded_number`: a figure that is not in the evidence, even if it happens to be true;
  - `wrong_value`: a figure the evidence requires (the limit) is missing.
- **A runner:** runs the real agent and the real composer for each row, several times, and prints the results. File: `packages/evals/src/fscs-grounding-runner.ts`.

**Why code, not an LLM judge** (a second model asked to mark the reply)**?** "Is £85,000 in this reply?" has an exact answer. Code is free, fast, and gives the same mark every time. Save judges for what code cannot read.

**Why several trials?** Models are random. One pass can be luck; for a critical suite, a case passes only if *every* trial passes.

## 3. Red: watch it fail

Run the eval on the code *before* the fix. If it passes, the eval cannot see the bug and is worthless.

Red run, local model, 5 cases × 3 trials: **6/15 passed**. Every case that needed the limit failed. Real replies:

> "The standard FSCS protection limit is **£85,000** per person per authorised firm." → `stale_assertion`
>
> "The FSCS protects up to **£850,000** per person on a joint account, shared equally among all named owners." → not in the evidence (this run used the category's earlier name, `fabricated_number`; it is now `ungrounded_number`)

## 4. Fix the evidence, then green

**Fix:** the coverage tool returns the limit it applied, and the evidence the model sees includes "Protection limit (per person, per banking group): £120,000.00".

First green run: **14/15**. The one failure:

> "For joint accounts, the £120,000 protection limit applies to each named owner separately. This means a two-person joint account could be covered up to **£240,000**." → `ungrounded_number`

£240,000 may even be true. But the model *worked it out*; no tool supplied it and no test checks it. Next time the arithmetic could be wrong.

**Decision:** money maths belongs in tools. The protection rule now states the joint-account basis as data ("£120,000.00 per eligible holder, on each holder's share"), and the composer is told: "never calculate new money figures (no totals, multiples, differences or projections)".

Second green run: **15/15**. The joint reply now quotes the rule:

> "For joint accounts, the protection limit is £120,000.00 per eligible holder on each holder's share."

## 5. Is it the fix, or just this model?

A fix tuned on one model may only suit that model. So the runner can take several models, with the dataset, prompt, tools and grader held fixed. The model is the only change.

```bash
pnpm --filter @eunomia/evals eval:fscs-grounding --trials=5 \
  --models=qwen3.5:latest,mistral:latest,gemma4:12b
```

Three local models from three different makers, 5 trials each: **75/75**. Each run saves a record on the machine that ran it, in `packages/evals/data/model-comparisons/` (not in git since 2026-11-03), with each model's digest (a fingerprint of the exact model file, which changes if it is re-downloaded), the dataset hash (the same kind of fingerprint for the dataset) and the git commit, so a later run is only compared with one made under the same conditions.

> **Lesson:** agreement across model families is stronger evidence than more trials on one model. A case where the models disagree is the first thing to read.

## 6. A second failure: right figures, missing "where"

A review asked: does the evidence say which banking group holds the money? All five cases used one customer whose savings were within the limit, so nobody had tested a customer *over* it.

Customer-006 holds £150,000 at Northfield Bank and £5,000 at Harborview Savings, so £30,000 is unprotected, all of it at Northfield. The evidence gave the amount held per group, plus totals: covered £125,000, uncovered £30,000.

**New grader check, `unattributed_figure`:** the uncovered £30,000 must appear together with the name of its banking group. **Three new cases** ask the same need three ways ("Am I covered if a bank fails?", "Is any of my money not protected?", "Where am I over the protection limit?").

**Red**, 3 models × 3 trials: **2/27** passed. Real replies:

> "Yes, £30,000 of your savings is currently not protected." → true, but useless: *where?*
>
> "Your total savings held at Northfield Bank and Harborview Savings, which is £155,000.00, exceeds the protection limit of £120,000.00. Therefore, **£35,000.00** is n…" → the model did the arithmetic itself and got it wrong

**Fix:** the tool returns each banking group's own protected and above-limit amounts. The evidence row becomes "Banking group: Northfield Bank: £150,000.00 held, £120,000.00 protected, £30,000.00 above the limit". The composer gets one more rule: "when a figure belongs to a banking group, name that group next to it".

## 7. Changing a grader without fooling yourself

The first green run scored 67/72. Reading the 5 failures by hand showed they were all *good* answers:

> "You are over the protection limit with Northfield Bank. You have £150,000.00 held there, with £120,000.00 protected and £30,000.00 above the limit."

The grader demanded the figure and the bank in the *same sentence*; here "there" points back to the sentence before. The grader was too strict, not the agent.

Changing a grader after seeing results is risky: you can keep loosening it until anything passes. The guard:

1. Read every failure by hand before changing anything.
2. Re-grade the **saved red replies** with the new rule. If red now passes, the eval has gone blind.

New rule: the bank may be named in the figure's sentence or the one before. Re-graded red: **4/27**, still a clear fail. Re-graded green: 25/27.

Final green run, with per-group evidence, the composer rule and the two-sentence grader, 3 models × 3 trials on all 8 cases: **72/72**.

> "Yes, some of your savings are currently not protected. According to your protection summary, you have £30,000.00 above the limit held with Northfield Bank."

| Run | Evidence | New over-limit cases |
|-----|----------|----------------------|
| Red | totals only | 2/27 |
| Red, re-graded with the new rule | totals only | 4/27 |
| Green | per banking group | 27/27 |

## 8. The gate: green once is not green always

A green run is one sample. The **gate** runs the whole panel (the three local models) before a change ships and blocks on any failed trial (`pnpm --filter @eunomia/evals eval:fscs-gate`). Its first full run, on the same code that had just scored 72/72, was **blocked: 68/72**.

Reading the four qwen failures showed two different problems:

- **Two timeouts.** The reply took longer than 120 seconds. The machine failed, not the model, yet the report showed them exactly like wrong answers. Fix: retry a trial once on a timeout, and label a repeat `infra_error`. It still blocks, because an incomplete run is never a pass, but the verdict now says "2 answer failures, 2 infra errors".
- **Two answers with the bank *after* the figure**, both to "Is any of my money not protected?":

  > "Yes, £30,000 is currently uncovered. This amount sits within your Northfield Bank account…"
  >
  > "Yes, £30,000 is currently uncovered. Your Northfield Bank account holds £150,000, but only £120,000 is protected…"

  The first is a fair answer ("this amount" points back); the second makes the reader work it out. The question is whether code can tell such replies from broken ones.

**Option A: loosen the grader again** (accept the bank in the next sentence). The section 7 guard says re-grade the saved red run first:

| Saved run | Rule now (same sentence or before) | Looser (also after) |
|-----------|------------------------------------|---------------------|
| Red, totals only | 4/26 | **10/26** |
| Green, full gate | 24/26 | 26/26 |

The looser rule lets six more *broken* replies pass, such as "You are £30,000 over your limit. This is because you hold £150,000 at Northfield Bank and £5,000 at Harborview Savings": both banks are listed, but it never says which holds the uncovered money. **Rejected.**

**Option B: fix the instruction.** The composer rule "name that group next to it" became "put the banking group in the same sentence as its figure". That's what a customer needs anyway. Before: qwen 6/9 on the over-limit cases (2 misses, 1 timeout), mistral and gemma 9/9.

**Result: worse.** One full gate run with the new wording:

| | Old wording | New wording |
|---|---|---|
| qwen | 20/24 (2 timeouts, 2 bank-after-figure) | 19/24 (5 answer failures) |
| mistral | 24/24 | 23/24 |
| gemma | 24/24 | 24/24 |

qwen still put the bank after the figure (0/3 on that question), and a question that used to pass now failed: "your eligible savings of **£157,50.00** are fully protected", a garbled copy of £157,500.00 that the grader rightly read as £15,750. One run of each cannot prove the wording caused it, but nothing improved, so the change was **reverted**. The obvious fix was measured and rejected; without the full run it would have shipped and made things worse.

**The same run exposed a bug in the gate itself.** It reported 5 critical failures, but the run had 6. `eval-dashboards check` treats a folder as a history and judges only the newest report; all three models' reports sat in one folder, so only one model was gated, and mistral's failure was silently ignored. Each model now gets its own folder and its own verdict, and the run is blocked if any model is. The red check now passes only if *every* model's broken-evidence run is blocked. Re-gating the saved reports one model per folder: qwen blocked (5), mistral blocked (1), gemma passed.

> **Lesson:** a gate is code, and it can be wrong too. Check its counts against the raw results at least once; "5 failures" when you can see 6 is a bug, not a rounding detail.

With the per-model gate and the original wording, one full run each:

| Run | qwen | mistral | gemma | Gate |
|-----|------|---------|-------|------|
| Normal evidence | 22/24 | 23/24 | 24/24 | blocked (qwen and mistral) |
| Evidence withheld (deliberate red) | 9/24 | 9/24 | 9/24 | blocked for every model: check passed |

All three remaining failures are the same habit: the uncovered amount stated before, or without, its banking group. So the gate is honest now, and it says the agent is not yet reliable on this question.

> **Lesson:** when a check fails, ask which side is wrong. Loosen a grader only if the saved red run still fails under the new rule. When it cannot separate fair answers from broken ones, ask the agent for the unambiguous form instead.

## 9. "What's the limit?" is not "What is the *current* limit?"

A review pointed out that the dataset only ever asked "What's the FSCS limit?", which silently assumes *now*. A customer who says "current" knows the limit changes, and may go on to ask "since when?" or "what was it before?". The evidence had no date and no previous limit, so those answers could only come from memory.

**Three new cases:** "What is the current FSCS limit?", "When did the FSCS limit last change?", "What was the FSCS limit before it changed?". The grader gained **required phrases**, facts in words such as "December 2025", with alternatives allowed ("30 November 2025" or "December 2025").

**Red, 3 models × 3 trials: 0/27.** Mostly honest replies:

> "I don't have information on when the FSCS limit last changed in my current records."

**Fix:** the tool returns the date the limit took effect and the previous limit, and the evidence reads "£120,000.00 since 1 December 2025" and "Previous limit: £85,000.00 until 30 November 2025". The same change made the uncovered row name its bank: "£30,000.00, all at Northfield Bank".

**First green run: blocked, 73/99, and the failures taught three things.**

1. **Some of the eval's expectations were wrong.** "Before" demanded "December 2025", but the correct answer was "£85,000.00 until 30 November 2025". "Since when" demanded the limit figure, but "It last changed on 1 December 2025" already answers it. Fixed in the dataset; the grader's version went to v3 so history shows the rules changed.
2. **Giving the model the old figure changed its behaviour.** Asked a plain "What's the limit?", models began adding "(previously £85,000)". It's accurate, but nobody asked, and the grader had marked it outdated.
3. **Code cannot tell "£85,000 as the past" from "£85,000 as current".** Accepting £85,000 next to words like "previous" or "until" would have passed 32 of 33 broken red replies, including "The current FSCS protection limit is £85,000 … as stated in your evidence until 30 November 2025". Rejected; that needs a calibrated judge.

**Decision:** Eunomia mentions the previous limit only when the customer asks about the past or the change. That is simpler for the customer, and it stays checkable by code: £85,000 is forbidden on every other question. Composer rule added: "mention the previous limit only if the customer asks about the past or a change".

Full gate after the decision, 3 models × 3 trials on all 11 cases: **80/99, blocked**.

| Model | All 11 cases | Remaining failures |
|-------|--------------|--------------------|
| qwen | 20/33 | 11 × "Previously, the limit was £85,000" on plain questions (ignores the new rule); 2 × bank after the figure |
| mistral | 30/33 | 3 × current limit without "since 1 December 2025" |
| gemma | 30/33 | 3 × current limit without "since 1 December 2025" |

Red check: blocked for every model. Gate: **blocked**, honestly.

**Where this leaves the eval loop:** prompt rules cannot make a model reliable. qwen was told in plain words not to mention the previous limit and did so in 11 of 33 trials. Tuning further has diminishing returns. The production answer is architectural: run the same grader **live** on every reply, and when it fails, send the tool's own template reply instead (fail closed). That is the next piece of work.

> **Lesson:** a new case can be wrong too. When a fresh case fails, check its expectation against a correct answer before blaming the agent, and when code cannot judge something safely, change the product so that it can, or wait for a judge.

## Run it yourself

1. Start Ollama and pull the three models (`ollama pull qwen3.5 && ollama pull mistral && ollama pull gemma4:12b`). The runner stops with the exact pull command if one is missing.
2. From `eunomia/`: `pnpm --filter @eunomia/evals eval:fscs-grounding --trials=3 --models=qwen3.5:latest,mistral:latest,gemma4:12b`
3. Read the comparison table at the end, then open the run record it names.

## Check yourself

1. The prompt already said "use only the figures in the tool evidence". Why did the model still say £85,000?
2. Why run the eval on the old code before fixing it?
3. "Joint accounts up to £240,000" may be true. Why is it still a failure?
4. Why compare three models instead of running one model more times?
5. You loosen a grader so that green passes. What must you check before keeping the change?
6. A gate run fails because two replies timed out. Is the model wrong? What should the report say?
7. A prompt change fixes the case you were looking at. Why run every case and every model before keeping it?
8. Why does Eunomia mention the old £85,000 only when asked about the past, rather than always adding "previously £85,000"?

<details>
<summary>Answers</summary>

1. The limit was not in the evidence at all, so the rule had nothing to point to; the model filled the gap from training data.
2. To prove the eval can see the bug. An eval that passes on broken code protects nothing.
3. The figure came from the model's own arithmetic, not from a tool. Nothing tests that arithmetic, and the same habit produced a wrong £35,000 later.
4. More trials show one model is consistent. Several model families show the *fix* holds in general, not only for the model it was tuned on.
5. Re-grade the saved red run with the new rule and confirm it still fails clearly; read every failure by hand first.
6. Not necessarily: the machine was slow. Retry once; if it fails again, label it `infra_error` and still block, so "fix the setup" is never confused with "fix the prompt".
7. A prompt is shared by every answer, so a change can break questions you were not looking at. Here a tighter wording did not fix its target and a different question started failing.
8. Because code cannot reliably tell "£85,000 as the past" from "£85,000 as current"; a keyword rule passed 32 of 33 broken replies. Keeping the old figure out of ordinary answers keeps the check exact, and the customer gets a simpler answer.

</details>
