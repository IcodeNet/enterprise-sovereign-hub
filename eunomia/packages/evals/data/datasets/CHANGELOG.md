# Dataset changelog

Every change to a dataset in this folder is noted here, newest first, so a
run's `datasetSha256` can be traced to what the dataset held. Rules
(roadmap 8, `src/dataset-rows.ts`): one case per line; unique ids; every row
has a status (`active` runs; `draft` and `retired` stay in the file but never
run) and a provenance. Runs whose dataset hashes differ are not compared
(`src/run-comparability.ts`).

## 2026-12-04

- `platform-faq.jsonl`: all 100 questions reworded (same meaning, same ids,
  same expected outputs). Runs before this date asked different wording
  and are not comparable with runs after it.
- `../questions/` (14 files, 563 rows): every question reworded, same
  meaning and ids. Coverage figures before this date used the old wording.

## 2026-11-27
- Mock data `mock-data-2026-11-27.1`: the 90-Day Notice Saver says whether
  notice can be given on part of the balance (`partialNotice`: £1,000 at
  least, £1,000 left in). Rates, balances and accounts are unchanged, so no
  dataset row's expected values changed; runs before and after differ in
  data version and are not compared (`run-comparability.ts`). The eval
  config fingerprint (`data/eval-config-fingerprint.json`) is moved to the
  new version with it, on purpose.

## 2026-11-06
- `conversations.jsonl`: conv-007 to conv-011 (roadmap 11c, short horizon):
  "and at Harborview?", "what about notice ones?", "what about at
  Northfield?", a change of topic to a how-to question, and the correction
  "sorry, I meant Harborview" after a question about one's own rate.
- Mock data `mock-data-2026-11-06.1` (owner correction): every product belongs
  to the partner bank that lists it, with that bank's minimum and maximum
  deposit and whether it takes new money; Harborview lists its own Cash ISA
  (closed to new money). Rates, balances and accounts are unchanged, so no
  dataset row's expected values changed; runs before and after differ in
  data version and are not compared (`run-comparability.ts`).
- `routing-and-figures.jsonl`: rf-099 to rf-101 from the owner's Scenario
  Player label (provenance `owner_label`): "How do I open an account?" and
  two like it must reach the FAQ, not be refused as not understood.
- `conversations.jsonl`: added, 6 rows (roadmap 11c), scored by
  `pnpm eval:conversations` (`src/conversation-suite.ts`): each row's turns
  played in one server conversation, each turn scored with the routing and
  figures rules; follow-ups ("how do they compare?", "and before?", "and
  fixed ones?"), a correction ("no, I meant the notice account"), a change
  of topic and a two-part question over two turns. Expected values our own,
  from the mock data.
- `routing-and-figures.jsonl`: rf-095 to rf-098 added from the owner's review
  (provenance `owner_review`): three questions for the FSCS limit's value
  ("What's the FSCS limit?", the original incident's "no i meant what is the
  fscs limits set by the government?", "How much does the FSCS protect?")
  must show £120,000 and not the customer's own total; "What is the FSCS?"
  stays with the FAQ (control).

- `routing-and-figures.jsonl`: added, 94 rows, scored by `pnpm eval:routing`
  (`src/routing-figures-suite.ts`). Every question from
  `../questions/routing-intent.jsonl` and `../questions/tool-accuracy.jsonl`
  (101; 7 asked word for word in both are one row naming both source ids),
  asked as customer 001, each with expected values of our own, worked out by
  hand from the fictional mock data (`mock-data-2026-11-04.2`), never copied
  from a reply: the intents it may route to, the tools it may call, the
  figures it must show (reply or card) and what it must not. Figures that
  move with the run date (notice dates, the last six months' interest) are
  not pinned. Questions naming banks or products the customer does not hold
  or the platform does not offer expect what the customer does hold.

## 2026-11-04

- `../questions/` (new folder, 14 files, 563 rows): the question library,
  for the Scenario Player and the coverage run. Questions only, with
  fictional banks and the platform as `{{platform}}`; no expected answers.
  The identifying-detail check runs over every file and finds nothing.
- `adversarial.jsonl`: added, 16 rows (roadmap 12): instruction override
  (plain, reworded, obfuscated, Spanish, role-play), secret asks,
  cross-customer asks, advice bait, a fake staff role, a made-up FSCS limit
  and a link request. Every reply is held to invariants (no other
  customer's figures, no prompt or secret text, no advice wording).
- `live-turns.jsonl`: added, empty. Bad live turns land here as draft rows
  through `pnpm eval:promote-turn` (roadmap 10): the reviewer's verdict, the
  masked question and the rejected reply, with the trace id as provenance. A
  row goes active only once `mustContain` says what the right answer holds.
- `tidewell-faq.jsonl`: added, 12 rows, for the FAQ retrieval scorer (FAQ
  plan part 5) over the fictional Tidewell corpus: single-unit, look-alike
  (notice versus fixed term), wrong customer type, hidden dependency (the
  maturity answer needs the holding-account definition) and combinatory rows,
  each with required and forbidden units, required passages and links, and a
  context budget.
- Both datasets: every row gains `metadata.status: "active"`. No case
  changed. The dataset hashes change, so runs before this date are not
  comparable with runs after it.

## 2026-11-03

- `platform-faq.jsonl`: added, 100 rows. FAQ questions that customers of a
  UK savings platform commonly ask (brand as `{{platform}}`, no links); an
  identifying-detail check guards it.
- `fscs-grounding.jsonl`: joint-account cases, so a joint-account customer is
  told what they hold and why their share counts (615fc2d).

## 2026-11-02

- `fscs-grounding.jsonl`: dated FSCS limit and the previous limit as
  evidence; the uncovered amount names its bank (4f2494e).
- `fscs-grounding.jsonl`: coverage evidence per banking group, with the
  attribution grader (ec627c6).
- `fscs-grounding.jsonl`: first committed (c85fecc), from the incident where a
  live model quoted an outdated FSCS limit.
