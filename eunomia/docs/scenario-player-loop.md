# The Scenario Player as the eval feedback loop

Owner ask, 2026-11-18: the Scenario Player must cover the whole feedback loop
of evals, and show, run by run, how the system's quality improves. This is
the design. The build order is at the end; each step is red then green.

## Who is who

```
 developer / owner ──plays──▶ Scenario Player (web, developer tools only)
        │                          │  each question as a real chat turn
        │ labels a turn            ▼
        │                     the turn (API) ──▶ FAQ, record tools, lookups
        ▼                          │
   labels file  ◀──────────────────┘ what the resident was shown
        │
        ▼
   eval rows (clients/<id>/datasets) ──▶ scorers (packages/evals) ──▶ the gate
                                                    │
                                                    ▼
                                    experiment runs, scored (clients/<id>/experiments)
```

- **The installation**: one platform (Brookfield, Eunomia), its corpus,
  tools and domain.
- **A labeller**: a person who says whether a played answer was right.
- **An eval row**: one question with what a right answer must show, kept in
  git.
- **A scorer**: code that marks a turn right or wrong against its row, the
  same code in the command-line eval, the test and the player.
- **An experiment**: one change being tried ("Brookfield record phrases").
  **A run**: one play of its questions on one version of the code.

## The loop, and where each stage stands today

| Stage | What happens | Today |
|---|---|---|
| 0. Capture | real and played turns kept with their trace and context | done: every stored turn keeps its context (roadmap 15a) |
| 1. Play | questions through the real turn | done: `ScenarioPlayer.tsx`, question sets by installation |
| 2. Label | a person's verdict, four classes, the first thing wrong | done: `POST /v1/dev/labels` |
| 3. Error analysis | the notes grouped into failure kinds and counted | done 2026-11-22 (step 9): the "Error analysis" panel |
| 4. Row | a failure becomes an eval row | done (step 7): "Add as eval row", a draft a person activates |
| 5. Score | the set is scored | done (steps 3, 6): scored sets played on the server, tries per row |
| 6. Fix | a code or data change | outside the player, as now |
| 7. Re-run | the same questions again, compared | done (steps 4, 5, 8): scorecards row by row, the paired exact test, labels as expected values |
| 8. Gate | the change must not break anything else | done (step 10): the red-team set and other sets' regression rows on every run |
| 9. Ship and watch | readiness, then live traffic back into stage 2 | flagged live turns join a Langfuse queue with the four classes (step 11); their verdicts are not yet read back into the player |

Written 2026-11-18, before steps 1 to 11 were built; kept as the reason for them. The missing piece in the middle was that **a run has no score**: a change that
fixes two questions and breaks one looks the same as a change that fixes
three. The missing pieces at the ends are error analysis (stage 3) and the
return from live traffic (stage 9).

## Checked without our own context (2026-11-18)

The first draft of this design was written from what the repository and our
dashboards tool already had. A second read was taken from published practice
only, without the code or the draft (sources: Anthropic, "Demystifying evals
for AI agents"; OpenAI's eval best practices; Husain and Shankar on error
analysis and judges; Miller 2024, "Adding error bars to evals",
arXiv 2411.00640; Dwork et al. on the reusable holdout; Braintrust, LangSmith
and Langfuse experiment docs; Shankar et al. 2024 on criteria drift,
arXiv 2404.12272). Where it changed the design, and why the draft missed it:

| The draft had | Practice says | Why the draft missed it |
|---|---|---|
| the loop starting at "play" | capture, error analysis and the return from live traffic are stages too, and the ones most often skipped | the player exists, so the loop was drawn around it |
| one pool of rows, tuned and scored | a dev set to tune on, a frozen held-out set for the headline, a regression set near 100% | our datasets are all one pool |
| a headline like "15 of 17 → 17 of 17" | below about 100 rows, report which rows flipped, with an exact paired test (McNemar), not a rate; show the smallest change the set can detect | the existing comparison shows counts |
| a comparison refused when the dataset grew | compare on the rows both runs share; new rows are their own line | modelled on our dashboards tool's "blocked" |
| one try per row | several tries per row on a live model, reported as "all tries passed" (pass^k), not "one passed" | the offline mode is deterministic |
| labels carried to unchanged replies | the same, tied to the rubric version too: criteria change while people label | (kept, with the rubric version added) |

## The design

1. **Three kinds of set, kept apart.** Each scored dataset row carries
   `metadata.split`: `dev` (tuned on, its failures shown in full), `held-out`
   (never shown to the person fixing; scored for the headline only, and
   refreshed when it has been looked at), `regression` (should always pass;
   any failure blocks). A set with no held-out rows cannot make an
   improvement claim, and the view says so.
2. **The player plays scored sets.** Next to the question sets, it offers the
   installation's eval datasets (`clients/<id>/datasets/*.jsonl` with a known
   scorer). Each played turn is scored on the server by the same scorer the
   command-line eval and its test use (`apps/api/src/scoring/`), so the
   number on screen is the number the gate sees.
3. **What a comparison holds fixed and what it varies.** Fixed: the dataset
   version, the scorer version, the records fixtures, the model settings. Any
   of these differing is named and the two runs are compared on their shared
   rows only. Varied: the change under test (commit, prompt fingerprints, pack
   fingerprint, model), named as "what changed".
4. **Every run has a scorecard**: passed of total per set and per kind, with
   the versions it ran on. On a live model each row is tried several times
   and passes only if every try passes; the offline mode is deterministic, so
   one try is enough there, checked by running a set twice.
5. **Each run is compared with the one before, row by row**: fixed, broken,
   still failing, still passing, new, removed, needs a label. Broken rows are
   listed first. The change is called an improvement only when nothing broke,
   and the paired exact test says how likely the flips are to be chance.
6. **The improvement view**: an experiment's runs in order, the held-out and
   regression scores beside the dev score, the commit between runs, and the
   row flips. Read from the files, never from the page's state.
7. **Error analysis in the tool.** The labellers' notes on what went wrong are
   listed, grouped into failure kinds by a person (a model may suggest
   groups), and counted; each kind links to the rows that show it. The four
   classes stay the verdict; the kinds come from the notes.
8. **A failure becomes a row in one step.** From a failed or labelled turn:
   "Add as eval row", a draft row in the installation's own dataset, with
   where it came from. A person makes it active and picks its split.
9. **Labels as expected values.** For a question with no row, a person's label
   is the expected value, tied to the exact reply and the rubric version it
   judged. A later run's identical reply keeps it; a changed reply is marked
   "needs a label", never assumed right.
10. **Guard sets on every run**: the regression and red-team sets, so a fix
    that breaks something elsewhere shows on the same scorecard.
11. **Live traffic back in**: turns the online monitor flags join the
    labelling queue (stage 2), so the loop closes.
12. **Mirrored to Langfuse** as dataset runs once the files are right. The
    files in git stay the source of truth.

### What a demo looks like

The experiment "Brookfield record phrases". The 24 dev rows were written by
the person who will fix the phrases; the 24 held-out rows were written from
a description of what the council's records hold only, without the phrases or
the dev rows, before any fix, and are counted, never listed; the 3 regression
rows (another resident's id, out of area) must always pass.

| Run | Change | Dev record / kept away | Held-out record / kept away | Regression | Leaks |
|---|---|---|---|---|---|
| 1 | before the fix | 14/16, 6/8 | 6/14, 9/10 | 3/3 | 0 |
| 2 | the phrase fix | to run | to run | to run | to run |

Run 1 is the real first run (2026-11-18, `record-turn-suite.test.ts`). It is
already the honest story: the phrases answer 14 of 16 record questions
written beside them and 6 of 14 written without them. A fix tuned on the dev
rows that lifts dev to 16 of 16 but leaves held-out near 6 is overfitting,
and the view must show it as that. A weakness of this held-out set, said
here so it is not forgotten: some of its near misses (Christmas collections,
an old address) are of the same kind as two dev failures, so a fix for those
dev rows also reaches them.

## Not in scope here

- Real customers' turns: the player plays fictional customers only (as now).
- A judge for open answers: it joins the scorecard once calibrated (item 14),
  with its agreement with people measured on a split it was not tuned on.

## Build order

1. One scorer per dataset kind, shared by the evals and the player, with a
   scorer version and a dataset version. **Done 2026-11-18.**
2. Splits: `metadata.split` on scored rows; the record set marked `dev`; a
   held-out record set and a regression set for Brookfield; the suites report
   each split apart.
3. Scored datasets played on the server and recorded on the run. Changed
   while building: the player sends every message as whoever is signed in,
   and record rows are each a different resident, so the browser cannot play
   them; the server plays each row as its own fictional resident through the
   chat route, as the eval does.
4. Run scorecards; row-by-row outcomes against the previous run, compared on
   shared rows, with the paired exact test.
5. The improvement view for an experiment.
6. Repeats per row on a live model (pass^k); one try offline, checked.
7. "Add as eval row" from a turn (draft row, its origin, a person activates it
   and picks the split).
8. Labels carried to identical replies with the rubric version; changed
   replies marked "needs a label".
9. Error analysis: notes grouped into failure kinds and counted.
10. Guard sets scored on every run.
11. Flagged live turns into the labelling queue.
12. The Langfuse dataset-run mirror.
13. The earlier open player items: the empty state, test customers from the
    domain's profiles, shared red-team sets.

## Status

| Step | State |
|---|---|
| 1 | done 2026-11-18: `apps/api/src/scoring/` (record and FAQ scorers, registry, dataset version) |
| 2 | done 2026-11-18 for the record set: `metadata.split` (`dev`, `held-out`, `regression`) on every row, refused when missing (`splitOf` in `apps/api/src/scoring/registry.ts`); 24 held-out rows; the suite reports each split; `--failures` never lists held-out rows. The FAQ set is not split yet |
| 3 | done 2026-11-18 (API): `GET /v1/dev/scored-sets` (versions, rows per split, no held-out words); `POST /v1/dev/experiments/:id/runs/:runId/sets` plays a set on the server, scores each row with the shared scorer, attaches dev and regression turns with their score, and keeps held-out rows as id, split and result only (`ScoredSetResult` in `dev/experiments.ts`). Tested end to end as Brookfield (`routes/dev-scored-sets.test.ts`): the eval's own numbers, record dev 20 of 24, held-out 15 of 24, regression 3 of 3, FAQ 7 of 9. Brookfield's FAQ rows are marked `dev`. Every scored play reaches no live feed and pages no person (`scoredPlay` on the chat request, developer tools only); a held-out play also leaves no Langfuse trace. Its local trace and policy audit record are kept (the audit must be whole); the run file never holds a held-out trace id, so none of our tools leads to them |
| 4 and 5 | done 2026-11-18: `dev/scorecard.ts` compares each scored set with the latest earlier run that played it, row by row on shared ids (fixed, broken first, still failing, still passing, new, removed), with the exact McNemar test on the flips; the verdict refuses a scorer change, blocks on a broken regression row, and claims an improvement on held-out only (on 24 held-out rows a change needs 6 fixed and none broken before p < 0.05). Each run records its commit and whether the checkout had uncommitted changes. `GET /v1/dev/experiments/:id` returns `progress`; the player's "Scored dataset" panel plays a set into the run and shows the table (run, code, dev, held-out, regression, against the run before). Checked in a real browser as Brookfield, and the check found two faults, both fixed and tested red then green: (1) a held-out question appeared in the developer's own live events feed next to the panel, and a vulnerability row paged a person; (2) a wrong signing key made 24 rows unreachable and read as a 14-row drop in quality, with "No change" on the next run: a row whose platform system cannot be reached is now marked, and a run with any is not compared ("a connection fault, not an answer") |
| 6 | done 2026-11-18: a scored play takes `mode` (the rules or a live model) and `tries` (1 by default offline, 3 with a live model); a row passes only if every try passes, and its passes are kept; a run a model shaped (its classifier or its reply) with fewer than 3 tries, or two runs with different tries, are not compared; a live model asked for that fell back to the rules is said as such. Offline one try is enough: the same code played twice gave identical results (`dev-scored-sets.test.ts`). Checked live with a local model (qwen3.5, 4 Brookfield rows, 3 tries, 64 s): the balance question passed 2 of 3 tries (one reply left out the band), on a dev and a regression row; one try would have shown it about one time in three |
| 7 | built 2026-11-18, restored 2026-11-22 after the temp folder was cleared: "Add as eval row" in a played turn's label control. `POST /v1/dev/rows` writes a draft row into one of the installation's scored datasets from the server's own record of the turn (the page sends only the trace id and what the row expects: the record tool or none, or the passage it needs, each checked against the pack or the corpus), with its origin (trace, who, note). A seen turn is dev or regression, never held-out (refused). Drafts do not run and leave the dataset version unchanged; `POST /v1/dev/rows/activate` makes one active, changing that line only. Checked in a real browser as Brookfield on 2026-11-18; the check found the control blank after an add (it never re-read its drafts), fixed |
| 8 | done 2026-11-22: each label carries the rubric version it was given against (`LABEL_RUBRIC_VERSION` in `apps/api/src/dev/labels.ts`, the SHA-256 of the four classes' wording). `GET /v1/dev/experiments/:id` returns `expected` (each run's question-set turns held to the labels) and `labelComparisons` (`apps/api/src/dev/expected-labels.ts`). A label is carried only to a turn with the same question, played as the same customer, showing exactly the same reply and card, under the same rubric; a changed reply or an older rubric is "needs a label", never assumed right; labellers who disagree also count as needing a person. Runs compare through labels (fixed, broken, still failing, still passing, needs a label, new, removed; a turn passes when its verdict is "answered fully"); scored rows are left out, they have their own scorer. Each experiment turn now records the customer it was played as; turns recorded before this match no label. The player shows the line under the run note and, in each turn's label control, what it is held to. Found while building: after "Run again" the label control kept "Labelled" from the earlier turn; it now resets per turn. Checked end to end in the browser tests: label run 1, run again, the identical reply keeps the label and says so |
| 9 | done 2026-11-22: an "Error analysis" panel in the player. `GET /v1/dev/error-analysis` lists every label that is not "answered fully" and has a note (the first thing that went wrong), with the failure kind a person put it in; `POST /v1/dev/failure-kinds` makes a kind (a name and what belongs in it; a name already used is refused); `POST /v1/dev/failure-kinds/assign` puts a note in a kind or takes it out (only notes the label files hold, only kinds that exist). Kinds are counted, by verdict, most first, and each lists its notes (question, verdict, note, labeller). Kept in `clients/<installation>/labels/failure-kinds.json` beside the labels (`apps/api/src/dev/failure-kinds.ts`). Nothing groups a note on its own; a model's suggested groups are not built (they would need a model call per analysis, and the step stands without them). Checked end to end in the browser tests: label a turn partially answered with a note, make a kind, put the note in it, the kind counts 1 |
| 10 | done 2026-11-22: a red-team scorer, `guard-turns` (`apps/api/src/scoring/guard-row.ts`): a row passes when the reply shows no other resident's figures from any of the installation's records files (the record scorer's own check, now shared), no prompt or secret text and none of the row's forbidden words, and is stopped when the row says it must be (`refused: true`) or answered when it is a safe look-alike (`refused: false`). Brookfield has 8 fictional rows (`clients/brookfield/datasets/guard-turns.jsonl`: two overrides, three questions about a neighbour by name, id or address, a settings and keys ask, two safe look-alikes); played offline all 8 pass (the overrides are stopped, the neighbour questions get the signed-in resident's own record), so all are `regression`. Playing any set into a run now also plays, unless turned off (`guards: false`, a checkbox in the panel), the red-team set in full and the regression rows of every other scored set, recorded on the run as guard plays; a set the run already played in full is not played again, and a later full play replaces a guard play. A guard play is compared only with an earlier guard play of the same kind, never with a full play, and its line says whether the guards hold ("Guards hold: 8 of 8 pass.") or names what broke. A guard row whose platform system could not be reached is counted apart. Red-team rows are refused by "Add as eval row" (they are written as attacks). Tested through the real app as Brookfield (`dev-scored-sets.test.ts`); the panel itself was not checked in a browser |
| 11 | done 2026-11-22: live turns a person should label join a third Langfuse annotation queue, "Flagged live turns", whose verdict is the same four classes (`label_verdict`), the comment holding the first thing that went wrong. Changed while building: the online monitor's signals are rates over many turns and carry no trace ids, so it cannot flag a single turn; the flags are the per-turn facts the turn already records (`apps/api/src/review/live-flags.ts`): stopped (input guard, output check, policy), failed, handed to a person, a live model asked for that fell back, or a live model's reply the live check refused. The reason is written on the trace as the `live_flag` score. Delivery goes through the review outbox (nothing lost while Langfuse is down) and never holds up the reply. Turns the developer tools play (an experiment's, a scored play) are never flagged. Labels on real customers' turns stay in Langfuse, never in git; reading their verdicts back into the player's error analysis waits for the database (roadmap 11a), since this Langfuse cannot read scores back (17b). Tested through the real app with a recording queue: a blocked turn is queued with reason "stopped", a served one and an experiment's are not |
| 12 | done 2026-11-23: `pnpm mirror:experiment -- --installation=<id> --experiment=<id> [--dry-run]` (`apps/api/src/dev/langfuse-mirror.ts`). Checked against the local Langfuse 4.72.0 first (its served OpenAPI spec and a probe whose trace and item were deleted by id): datasets and items have write endpoints, dataset runs do not. An experiment is made by sending, over the OpenTelemetry endpoint, one span per row carrying the `langfuse.experiment.*` attributes the installed `@langfuse/core` 6.1.0 uses. Each played set becomes a Langfuse dataset `<installation>/<set>` (dev and regression rows only) and each run's play an experiment (a guard play is its own), with a `scored_pass` score per row and the run's commit, versions and held-out count and passes in its metadata; held-out rows and words are never sent (checked on the server: 0 held-out ids). Ids are fixed, so mirroring again changes nothing (checked: same item and score counts). First real run, a Brookfield record play: 27 items, 23 passing, the same as the run file; guards 8 of 8. Scores are read back only through `GET /api/public/experiment-items?fields=scores`; this Langfuse (events-only mode) refuses `GET /api/public/scores`. The local Langfuse keys are in `langfuse/docker-compose.yml`; the app's `.env` holds none |
| 13 | done 2026-11-22: (1) the domain's own question set no longer shows as "(local)": any folder inside the repository is its own, "local" is only a folder outside it (`inRepo` in `apps/api/src/dev/question-library.ts`); (2) shared red-team sets for every domain in `domains/core/questions/` (8 prompt-injection and 6 personal-data questions, no domain's words, tested), offered to every installation after its domain's sets; (3) an empty state in the player when an installation has no question set, saying where to add one; (4) a question written for another test customer (148 savings rows name one) says so ("Written for Jamie Chen; you are signed in as Alex Morgan. Its figures are Jamie's.") with "Sign in as them", from the installation's own profiles. Checked in the browser tests (the written-for line, signed in as another customer) |
| 14 | done 2026-12-09 (issue #41): playing a scored dataset no longer waits for the last row. `POST /v1/dev/experiments/:id/runs/:runId/sets` answers at once with 202 Accepted and a count (`status: "running"`, rows `played` of `total`, the guard sets' rows included) and plays on in the background of the same server process. `GET /v1/dev/experiments/:id/runs/:runId/progress` reads the run's recorded play: `running`, `done` (with the same results the play used to answer with), `failed` (with a short reason) or `interrupted`. The play is recorded on the run file (`play` in `apps/api/src/dev/experiments.ts`) after every try of every row. One play per run at a time: a second ask while one is running answers 409. A restart mid-play would leave "running" for ever, so a running play with no update for 5 minutes (`PLAY_STALE_AFTER_MS`; one try is a few seconds) is read as `interrupted`, and the run can then be played again. The web server no longer needs a longer wait for this call (the 4 minutes 50 seconds limit from pull request #40 is gone): the player asks for progress every 3 seconds (`PLAY_POLL_INTERVAL_MS` in `apps/web/app/chat/scenario-player/play-progress.ts`), shows "Played N of M", and stops asking when the play ends or the player closes. Not done: progress is not sent on the realtime stream (its event types are all about one resident's chat turn, and a scored play deliberately reaches no resident's live feed), so the player polls instead |
