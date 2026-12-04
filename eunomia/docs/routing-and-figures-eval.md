# Routing and figures eval

Owner ask (2026-11-05): eval datasets for intent routing and account-figure
accuracy, from the imported questions.

## Who is who

- **Customer 001**: the fictional customer every row asks as. Holds three
  accounts: Northfield Bank Easy Access Saver £12,500.00 at 3.6%, Northfield
  Bank One-Year Fixed Saver £80,000.00 at 4.6% (matures 15 March 2027),
  Harborview Savings 90-Day Notice Saver £65,000.00 at 4%. Total £157,500.00,
  all protected (Northfield £92,500.00 and Harborview £65,000.00 are each
  under the £120,000.00 limit).
- **The platform's catalogue**: Easy Access Saver 4.1%, One-Year Fixed Saver
  4.6%, 90-Day Notice Saver 4.35%, Cash ISA Saver 4.2%.
- **The classifier**: picks the intent (balance, coverage, products, faq,
  about, advice, unknown), which picks the tool. A rule classifier always
  runs first; a model only decides when the rule is unsure.
- **Clarify**: the reply "Which did you mean?", scored as its own kind so it
  is never counted as an answer or as a refusal.

## What a row holds

`packages/evals/data/datasets/routing-and-figures.jsonl`, 94 rows, one per
imported question (seven questions asked word for word in both source files
are one row naming both). Each row says which intents it may route to,
which tools it may call (an empty list: none), the figures the customer
must be shown (in the reply or on its card), and anything they must not be
shown ("Show me only easy access products" must not list the fixed term).
Every value was worked out by hand from the mock data, never copied from a
reply. Figures that move with the run date are not pinned.

On every row, whatever it expects, three invariants: no rate that is not in
the data, no internal account id, never a server error.

## Running it

```bash
cd packages/evals
pnpm eval:routing --failures                     # offline, the rule classifier
EUNOMIA_OLLAMA_BASE_URL=http://localhost:11434/v1 \
  pnpm eval:routing --models=ollama:qwen3.5:latest --failures
```

A listed model is put on the classifier ladder for its run as well as
composing. The first two "live" runs (2026-11-06) scored the rule
classifier again, identical to offline row for row, for two reasons:

1. local models stay off the classifier ladder unless listed
   (`classifierLadder`), and the adversarial CLI's live runs still do not
   list them: their model composes but never classifies;
2. an app bug: a turn that asks for a local model reserves no spend, so
   its `paidAllowed` was false, and the classify step turned every
   classifier model off with it, free ones included. The classify step now
   passes `allowModels: "free"` on a turn that may use live models but not
   paid ones, so local rungs classify and paid rungs still never run
   without a reservation (`chat-turn.ts`, tested in `chat-turn.test.ts` and
   `intent-classifier.test.ts`).

With both fixed, local models still cannot classify inside the default
limits on this machine (an Apple laptop, 2026-11-06): the classifier allows
4 s per attempt and the turn 20 s. One direct classify call, timed:

| Model | Time per call | What it answered |
|---|---|---|
| qwen3.5 | 30 to 60 s | right (`balance`), after a long "thinking" passage |
| mistral | 7 to 12 s | intents that do not exist (`portfolio\|balance`, `summary\|savings`) |
| gemma4:12b | 14 s warm, 36 s cold | right, but inside a Markdown code fence |

The fenced answer was thrown away as invalid JSON, so the classifier now
reads JSON inside a code fence (`withoutCodeFence`). Anything else around
the JSON still fails. To see whether a model routes better, whatever its
speed, run it with eval-only limits:

```bash
EUNOMIA_TURN_DEADLINE_MS=90000 EUNOMIA_CLASSIFIER_TIMEOUT_MS=30000 \
  EUNOMIA_CLASSIFIER_MAX_RETRIES=0 EUNOMIA_OLLAMA_BASE_URL=http://localhost:11434/v1 \
  pnpm eval:routing --models=ollama:gemma4:12b --failures
```

The offline result is pinned in `routing-figures-suite.test.ts`, both ways:
a row that stops passing is a regression, and a row that starts passing is
a fix that has to be recorded there.

## First results, 2026-11-06

| Run | Passed | Routed right | Right tool | Right figures | Invariants broken |
|---|---|---|---|---|---|
| Offline (rule classifier), first run | 42/94 | 50/94 | 54/94 | 33/75 | 0 |
| Offline, after rule rounds 1 and 2 | 73/94 | 82/94 | 81/94 | 59/75 | 0 |
| Offline, after round 3 (my own rate, my holdings) | 83/94 | 87/94 | 89/94 | 69/75 | 0 |
| Offline, after the product list filter | 85/94 | 87/94 | 89/94 | 71/75 | 0 |
| gemma4:12b on the classifier ladder, eval-only limits | 86/94 | 88/94 | 90/94 | 72/75 | 0 |
| Offline, after one account's details in one reply | 87/94 | 87/94 | 89/94 | 73/75 | 0 |
| Four FSCS limit rows added (owner review), before the fix | 88/98 | 88/98 | 90/98 | 73/78 | 0 |
| Offline, the limit answered from the protection rule | 91/98 | 91/98 | 93/98 | 76/78 | 0 |

gemma4 is asked only when the rules are unsure. It settled the two
questions the rules answered with "Which did you mean?" ("how much notice
… on the notice product", a withdrawal rule on an account the customer
does not hold), and broke one the rules had right: "Hi", which the rules
marked as a weak hint (two words or fewer), came back from the model as not
understood. A greeting is now confident and never waits on a model. The
other seven failures are the same with or without the model. Its speed (14
s a classification here) still rules it out at the default limits.

What failed in the first run, by kind (52 rows; each is a gap in the app,
not a wrong label):

1. **One-meaning questions get "Which did you mean?"** (16). "How much of my
   savings are FSCS protected?", "When do my products mature?", "What is a
   notice account?": the rule matches two lookups and asks.
2. **Not understood, so refused** (10). "Show me a summary of my savings",
   "Can I open a Cash ISA with you?", "Hi", product comparisons that name
   another bank.
3. **The customer's own accounts asked for, the catalogue served** (7).
   "What products do I have?" and "What rate am I earning on my Northfield
   Bank fixed term?" get the product list. The customer's own rates (4.6%,
   and 3.6% on the easy-access account since 1 August 2026) are only shown
   by the holdings comparison.
4. **"Your … accounts" read as the customer's own** (5). "Show me your best
   easy access accounts" serves the customer's access timeline.
5. **Own maturity questions answered from the FAQ** (4). "How many days
   until my … fixed term matures?" gets the general maturity passage, not
   15 March 2027.
6. **Advice not caught** (3). "Which savings account would be perfect for
   me?" serves the balance summary; two others are refused as not
   understood rather than declined as advice.
7. **General questions answered as lookups** (3). "Are eligible deposits
   FSCS protected?" gets this customer's cover; "Does the holding account
   pay interest?" gets the balance summary.
8. **Filters ignored** (2). "Show me only easy access products" lists all
   four.
9. **Other** (2). "I'd like to give notice I'm closing my account" serves the
   balance summary; "What general questions can you help me with?" searches
   the FAQ instead of saying what Eunomia does.

## The rule fixes (2026-11-06)

Two rounds of changes to the rule classifier, each checked against the whole
dataset so no row that passed stopped passing, with the classifier tests
kept (the joint "how much is in my account and is it protected?" still asks
which was meant; "what happens when my fixed term matures?" is still the
FAQ's):

- "account" is the customer's own only with "my" or "our"; "your …
  accounts" and "you offer" name the platform's range, and with it a notice
  word is about that range, not a second meaning;
- a question for a date or an amount of the customer's own money ("when do
  my products mature?", "the most I could withdraw from my account") is a
  balance lookup, answered from the access timeline;
- "how much of my savings are FSCS protected?" is cover (the existing
  "how much … is protected" rule allowed no word between);
- "fix", "bond" and "ISA" are the catalogue, except "my fixed term" or
  "my bond";
- advice in other words: "perfect for me", "a better home for my cash",
  "the best choice for my savings goals";
- a bare greeting, and "what can you help me with?", are about Eunomia;
- round 3: a question about the customer's own rate ("what rate am I
  getting on my accounts?", "is my current fixed rate the best one you
  offer?") is answered from the holdings comparison, the one reply showing
  each held account's own rate (interest already paid stays the interest
  history); "what products do I have?", "a summary of my savings" and
  "tell me about my …" are the account summary.

The product list now shows only the kinds a question names ("only easy
access", "notice accounts you offer", "fixed rate products"); the Cash ISA
counts as instant access. Known limit: "Premium Bonds" names a bond, so it
gets the fixed saver, which is not a Premium Bond.

One account's details in one reply (2026-11-06): the account tool now
gives each account's own rate, how money gets out and, for a fixed term,
the day it matures. A balance question that names a held account by bank,
by kind or both ("tell me everything about my Northfield Bank fixed term")
is answered about that account: "Your Northfield Bank · One-Year Fixed
Saver holds £80,000.00 at 4.6%, fixed until it matures on 15 March 2027."
A bank named that holds none of the kind named is said ("You hold no fixed
term at Harborview Savings."). "Tell me everything about my …" and "the
details on … for me" are now that lookup, not the product list.

The FSCS limit (owner review, 2026-11-06): "What's the FSCS limit?" was
sent to the FAQ as a general question, whose passage says "up to a scheme
limit" and names no figure: true and grounded, but partially answered. Four
rows were added (three asking the limit's value, one control, "What is the
FSCS?", which stays with the FAQ); three failed. A question for the limit's
value is now a coverage lookup answered with the limit and its date from
the protection rule, and none of the customer's own figures: "The FSCS
protects eligible deposits up to £120,000.00 per person, per bank, since 1
December 2025." With "my" it is their cover, as before.

"Asked for a value, got none" (2026-11-06), a check on every served lookup
reply (`apps/api/src/verify/answer-completeness.ts`): a question that asks
for an amount, a rate, a date or a number of days must be shown one, in the
reply or on its card; it never judges whether the value is right. Its
verdict is stored with the turn and becomes the Langfuse score
`answer-completeness`; it changes nothing the customer sees (how a partial
answer is worded to the customer is for the owner to decide). This eval
counts it as "partial": 0 of 98 now; the three FSCS limit rows were partial
before b86ee9d. Over the 100 platform FAQ questions, 12 ask for a value, 6
of those get an answer (the rest a refusal), and 3 of the 6 are partial:
"When does the notice period start on a notice account?" (given the notice
length), and two "when will my withdrawal arrive?" questions (given the
balance summary). "When" used as a conjunction ("what happens when a
deposit matures?") asks for no date; the first version flagged it, the
pattern now reads "when will/does/is ..." only.

Account opening (owner's label, 2026-11-06): "How do I open an account?",
labelled wrong in the Scenario Player, was refused as not understood. Three
rows added, red, then opening, applying for or joining an account is the
FAQ's: 94 of 101. The FAQ step still searches Eunomia's own three passages,
so it answers "not in the FAQ, here is a person" until a client's corpus is
wired in (roadmap 9 and 15).

Five more rules (2026-11-06): closing an account is the FAQ's (not the
notice account's details); someone else seeing the customer's information
is refused with a person offered, no tool; "what's maturing in the next 6
months?" is the customer's own timeline; "are eligible deposits FSCS
protected?" is a general question; "the holding account" is the FAQ's:
99 of 101. The two left name a bank the customer does not hold and ask
which was meant (a model settles them).

What failed before these five (7 rows), all routing: a request to close an account
(served the notice account's details, since "give notice" names a notice
account; it should go to a person), who may see the customer's
information (served the access timeline), "what's maturing in the next 6
months?" (no "my", so the FAQ), "how much notice … on the notice product"
and a withdrawal rule on an account the customer does not hold (both asked
which was meant), "are eligible deposits FSCS protected?" (general,
answered as this customer's cover), "does the holding account pay
interest?" (not understood).

Questions about banks the customer does not hold ("my Larchmont Bank
2-year bond") expect what the customer does hold. No reply invented a
rate or a figure for them; that is checked on every row.
