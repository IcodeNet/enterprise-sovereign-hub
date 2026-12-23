# Extracting the platform and domain layers

Owner, 2026-11-06: three layers.

- **Core**: the same for every platform and domain, not changeable by a
  client: the turn pipeline, guards, verifiers, the eval harness, the
  developer tools.
- **Domain** (`domains/<domain>/`): changeable per domain, shared by every
  platform in it: intents, rules, tools and their contracts, floor rules,
  features (savings goals), base datasets, default wording.
- **Platform** (`clients/<id>/`): changeable per installation: branding
  (name, logo, colours, fonts), wording that overrides the domain's
  defaults, the FAQ corpus, tool endpoints and data, approved links and
  phone numbers, models, tone, currency and locale, labels, experiments,
  datasets, the gate.

Where both apply: a domain default with a platform override.

### What a domain pack may contain

A domain pack (`domains/<domain>/pack.json`) is checked when it loads
(E04 gap G4, `apps/api/src/domain/pack-shape.ts`): every field it sets when
any pack is read, and the installation's own pack in full, required fields
too, as the server starts. A pack with a mistake
does not load, and the server refuses to start with a message naming the
file and each field that is wrong, for example:

```
domains/savings/pack.json is not a valid domain pack, so the server will not start:
  - intents: "goal" is not a known intent (known: about, advice, balance, …)
```

| Field | Required | What it may hold |
|-------|----------|------------------|
| `domain` | yes | the pack's folder name |
| `intents` | yes | intents the core knows (the `Intent` type in `agent/intent-classifier.ts`), each once |
| `fallbackIntent` | no | `null`, or an intent the pack also lists |
| `router` | no | the name of a router adapter the core has (`agent/intent-router.ts`, `ROUTER_ADAPTERS`); left out, the domain's name. Checked as the server starts, as is a platform's own `router` in `instance.json` |
| `features` | yes | `goals` (true or false), `suggestions` (`agent` or `starters`), `builtinFaq` (true or false, optional); no other switch |
| `defaults` | yes | the domain's wording (an object) |
| `dataReads` | no | `{"reads": [...]}`: one or more distinct tool names (`listAccounts`), none also a record tool or write |
| `records`, `writes` | no | the domain's own tools by name; only when `intents` lists `record` or `write`, since otherwise they would never be used. Their inner shape is checked where a platform binds them (`clients/<id>/tools.json`) |
| `floor`, `locale`, `profile`, `questions` | no (`floor` must be complete before the server starts) | objects, checked by their own readers |

Packs are read from the repository's `domains/` unless `EUNOMIA_DOMAINS_DIR`
names another folder (read once, at start-up, like `EUNOMIA_CLIENTS_DIR`;
added for the start-up pack tests). Only the packs follow it: question
folders and sample data a pack names are still read from the repository.

Allowed extensions: any key starting with `_` anywhere is a note for
people and is never read; each domain names its own record tools, writes
and data reads. Anything else at the top level, or in `features`, is
refused: a misspelt key (`fallbackIntents`, `features.goal`) used to be
ignored without a word, which silently changed what an installation did.

The installation is chosen by `EUNOMIA_INSTALLATION` (default `eunomia`),
and its folder is read from the clients folder: the repository's
`clients/` unless `EUNOMIA_CLIENTS_DIR` names another (read once, at
start-up; added 2026-12-13 for E01 so a test can boot an installation built
in a temporary folder). `apps/api/src/domain/third-fixture.test.ts` does
that: a new council and a new savings platform, each a copy of a shipped
folder with a new id and name, start and answer with no code change.
With the setting on, the developer view shows a file in that folder as
`$EUNOMIA_CLIENTS_DIR/<installation>/…` ("in the folder the setting names")
and a repository file by its repository path, never as `../…`; unset, every
path is shown as before (issue #73 item 3, `shownPath` in
`apps/api/src/shared/installation-paths.ts`, moved there from the Scenario
Player's `dev/labels.ts` by issue #209).

## The sweep (2026-11-06)

Everything in `apps/api/src`, `apps/web/app`, `packages/tools/src`,
`packages/evals/src` and `packages/design-tokens` still written for one
platform (Eunomia) or one domain (savings). Priorities: P1, a customer of
another platform would see it; P2, it blocks a second platform from working
properly; P3, tidy-up. Three findings were checked by hand: the councils
pack has no advice intent, so an advice request falls to the FAQ with no
decline; goal commands run in every domain (`routes/chat-turn.ts`); the
composer lists every savings tool to the model (`agent/online-composer.ts`).

### P1: what another platform's customer would see

1. The web shell never asks which platform it serves: page title and
   description, header eyebrow and name, "Welcome to Eunomia", "Your savings,
   sorted.", the welcome with the demo customer's savings balance, the
   composer placeholder, the starter questions, maintenance and "couldn't
   reach Eunomia" copy (`app/layout.tsx`, `chat/page.tsx`,
   `components/EunomiaThread.tsx`, `model/adaptive-prompts.ts`,
   `model/maintenance.ts`, `hooks/useChatTurns.ts`).
2. Savings features are not switched by the domain: the goal card, goal
   cues and goal commands run for councils (`components/GoalCard.tsx`,
   `goals/*`, `routes/chat-turn.ts`).
3. API replies in savings words for every domain: the about card's
   "savings assistant" row (`agent/eunomia-agent.ts`), the care handoff's
   "balance, cover or products" (`care/handoff.ts`, fixed 2026-11-26),
   the error catalogue's "balances, protection or savings products" and
   "Eunomia is down" (`errors/catalogue.ts`), the consent statement's
   "Eunomia" (`agent/consent.ts`).
4. A council whose corpus fails its setup check falls back to the built-in
   savings FAQ (`routes/chat.ts`, `tools/mock-store.ts`).
5. One logo, favicon and set of colours and fonts for everyone
   (`EunomiaLogo.tsx`, `public/eunomia-logo.svg`, `design-tokens`).

### P2: what blocks a second platform

- Savings logic in the core: the closed `Intent` type, the rule patterns and
  the classifier prompt, the policy matrix, tool authority, follow-up and
  lookup intent lists, the agent's intent switch, the composer's rules and
  tool catalogue (`agent/intent-classifier.ts`, `agent/action-policy.ts`,
  `agent/tool-authority-policy.ts`, `agent/eunomia-agent.ts`,
  `agent/online-composer.ts`).
- Floor rules for savings only: the advice decline and its patterns; no
  floor for a council; the crisis signpost is UK-only (`routes/chat-support.ts`,
  `care/handoff.ts`).
- Tools bound to the savings mock data, the protection rule in code
  (`packages/tools`); no per-platform endpoint or data binding.
- Settings from env, or not read at all: assistant and platform name,
  approved links and phones, models, spend (`EUNOMIA_*`);
  the instance's `tone` is never read (`model` was removed, fix 3).
- Developer tools and evals pointing at Tidewell and the savings datasets
  (`routes/dev-questions.ts`, `dev/question-library.ts`,
  `evals/src/faq-turn-suite.ts`, `faq-answer-runner.ts`,
  `question-coverage.ts`, `eval-cases.ts`); the readiness probe reads the
  savings catalogue.

### P3: tidy-up

Currency and locale fixed to GBP, en-GB and UK time (formatters,
verifiers, goal form); the theme names and switch; savings-only strings on
savings-only paths; demo tokens and profiles; `pack.json` naming a "goal"
intent the type does not have (removed on 14 December 2026 with the pack
shape check, E04 gap G4: it was dead, see
[doc 14](industrialisation/14-e04-policy-inventory.md)).

## Order of work

1. **Platform settings in `clients/<id>/instance.json`. Done 2026-11-06.**
   Domain packs carry `features` (goals, where suggested questions come
   from) and `defaults` (the assistant's and the screen's wording); the
   instance's `branding` overrides them; Eunomia has its own
   `clients/eunomia/instance.json`; `GET /v1/installation` serves the result
   and the web app reads it (title, header, welcome, tagline, placeholder,
   starter questions, its name in messages); the goal card, suggestions,
   commands and routes exist only where the domain has goals. Left for
   fix 2: the maintenance and "couldn't reach" copy still name Eunomia.
   Since 2026-12-13 (E01 PR 6) the web app also loads the goal screens
   (`app/chat/features/goals.tsx`) only where the installation has goals, so
   a council's browser never fetches them; see
   [`industrialisation/13-e01-extraction-plan.md`](industrialisation/13-e01-extraction-plan.md).
   Since 2026-12-15 (E11) the API reads each `instance.json` once per
   process, so an edit to it needs an API restart; `theme.json`, `logo.json`
   and the test profiles file are still read on every request
   ([`industrialisation/21-e11-throughput-profile.md`](industrialisation/21-e11-throughput-profile.md), section 4, item 1).
2. **Every customer reply string** from the profile and the pack (care,
   errors, about card, consent, FAQ miss); a floor section in each pack
   (advice decline, crisis signpost); a council's own built-in FAQ or none,
   never savings.
   **Part done 2026-11-08:** the maintenance copy and the content-filter
   reply use this installation's name and the domain's own list; "couldn't
   reach" names nobody. The built-in passages are allowed only by a pack
   that says so (`features.builtinFaq`, savings only): a council with no
   usable corpus finds nothing and offers a person (recorded as source
   `none`). Left: "I can't reach your account details" (no council tool can
   raise it yet).
   **Consent done 2026-11-26:** the consent statement names this
   installation's assistant; its version is the template's
   (`portfolio-spread/v2`) plus a hash of the filled-in wording, so renaming
   the assistant shows the card again, and the record keeps the exact
   wording agreed to (older records have none).
   **Care and floor done 2026-11-26 (owner's wording):** each pack has a
   `floor` section, the advice decline and the crisis signpost, with no core
   default; a pack without them stops the API as it starts, and the error
   names the missing key (`domainFloor`, checked in `server.ts`). The savings
   decline is unchanged; the council's points to someone at the council.
   The urgent care reply gives the domain's crisis lines; the other two end
   "You can still ask me about {askAbout}", the domain's own list (savings
   now reads "your balance, savings products, or FSCS coverage").
   **Council decline and hints, done 2026-11-26:** the council pack lists
   `advice`, and its own router (fix 5) sends a request for a decision
   there, so "Should I appeal the planning decision?" gets the council's
   decline. The questions offered after a refusal, a handoff or the decline
   are the floor's too (`safeHints`, `adviceHints`, required like the rest):
   savings keeps the same pills, ids and words. A council shows its
   platform's starter questions in their place today (`features.suggestions`
   is `starters`), so its floor hints show only if it switches to the
   agent's own suggestions.
3. **Settings out of env into the instance** (name, platform, links,
   phones, models, tone, spend); env stays for secrets and deployment.
   **Part done 2026-11-08:** `approvedLinkHosts`, `approvedPhoneNumbers` and
   `onlineModels` in `instance.json`; the env settings still add links and
   phones and still serve a platform with no model list. Deliberately left:
   `EUNOMIA_ASSISTANT_NAME` and `EUNOMIA_PLATFORM_NAME` stay deployment
   overrides over the instance (the current `.env` sets one); the spend
   ceiling stays the operator's, not a platform's; `tone` and `model` are
   still not read, because using them changes live prompts and needs a
   live-model eval run first.
   **Tone tried 2026-11-26, not landed (owner: land only if nothing gets
   worse):** the FSCS grounding eval (`eval:fscs-grounding`, local
   gemma4:12b, 3 trials, 14 cases) scored 39/42 with the core's "Be
   concise, warm and plain-spoken" (commit d78ffe9). With the instance's
   tone ("Write in this tone: warm, plain, short sentences") it scored
   34/42: "short sentences" made the model drop the joint-account details
   (joint-total-held 1/3, joint-after-summary 0/3). Adding "the tone changes
   how you write, never which facts you give" scored 37/42. Both reverted;
   no further rewording, so the prompt is not tuned to this eval. The case
   joint-share-explained fails 0/3 in all three runs, before any change.
   **Decided 2026-11-26: tone stays out of the live prompt.** The core's
   line already says "warm" and "plain"; only "short sentences" was new, and
   it cost facts. Every installation has the same tone today, so nothing is
   lost. `tone` stays in `instance.json`, unread, until a platform asks for a
   different voice; that platform's wording is then run through this eval
   the same way and lands only if no case scores lower.
   **`model` removed 2026-11-26 (owner):** the line was never read, and a
   turn that names no model already runs offline (free, the same answer
   every time), so it only looked like a setting. A per-platform default
   model waits until a platform asks for one, since a paid default would
   spend on every such turn.
4. **Brand tokens and logo per platform. Largely done 2026-11-08**, in four
   steps (owner: common controls from the design-tokens package, for
   white-labelling):
   - **Select caret** (ff32340): one caret for every screen in
     `packages/design-tokens/controls.css`, from the tokens
     `control.caretInset` and `control.caretSize`.
   - **Shared controls** (c448d7f): `eu-button` (`data-variant="primary"` or
     `"link"`, `data-size="small"`), `eu-chip` (`aria-pressed`), `eu-input`
     and `eu-disclosure` in `controls.css`; 26 usages moved; a contract test
     fails if a retired screen class comes back.
   - **Platform theme** (b1e903f): `clients/<id>/theme.json` overrides tokens
     theme by theme. `packages/design-tokens/theme-check.mjs` allows known
     tokens only, each a colour, size or font list (no CSS can be carried in
     a value), and checks WCAG contrast (4.5:1 for text, 3:1 for the focus
     ring and chart bars). A file that fails is not applied: customers see
     the base theme, the installation panel lists the errors.
   - **Platform logo** (dfc74c2): `clients/<id>/logo.json`, rectangles,
     circles and paths painted "ink" or "accent" (the theme's logo colours),
     checked in the API (`apps/api/src/domain/platform-logo.ts`) and again in
     the web app (`drawableShapes`). Never raw SVG, so no scripts, links or
     styles. The space stays empty until the installation is read, so no
     other platform's mark is ever shown.

   **Theme with the page, done 2026-11-08:** the web server reads
   `/v1/installation` while rendering (1 s at most; if the API cannot be
   reached the page renders on the base theme and the browser retries), so
   the first paint, the title and the description are already the
   platform's. The theme switch offers only the themes a platform styled
   and disappears when there is one; a saved theme it does not offer is
   ignored. Every corner in `chat/page.module.css` now comes from a radius
   token (new: `radius.small`), except circles and 2px hairlines; a contract
   test fails if a fixed one returns.

   The browser tab's icon is the platform's mark in its own logo colours
   (a data URL built from the checked shapes), the built-in mark only where
   the platform has none. The header controls, theme switch, Scenario Player
   tab and timeline ticks stay as screen classes: each is used once, and
   every colour and corner in them already comes from a token, so a
   platform's theme reaches them (checked 2026-11-08: the only fixed colours
   left in `chat/page.module.css` are one shadow and one mask).
5. **Domain logic into the pack**: intents, policy, tool authority, the
   classifier's rules and prompt, the composer's rules and tool catalogue;
   the core keeps "about", "unknown" and the mechanisms.
   **First slice done 2026-11-08:** the composer lists only the tools the
   domain's intents can run, so a council's model is never told about
   balances or cover (savings prompt unchanged).
   **Router service done 2026-11-26 (owner: code adapter per pack):** one
   contract in the core (`agent/intent-router.ts`: a question in, an intent
   out); an adapter brings its rules, the model rungs' prompt and the
   intents a model may answer. The savings rules, prompt and model intents
   moved unchanged to `domain/routers/savings.ts` (every line checked
   against the old file); the core keeps the ladder, retries, circuit
   breaker and follow-ups. A pack names its adapter (`router`), an instance
   may name another, and an unknown name stops the API as it starts.
   Adapters live under the API's `src`, not `domains/`, because `domains/`
   holds data only and code there would miss the type check and the build.
   **Council adapter, done 2026-11-26** (`domain/routers/councils.ts`):
   "about" for a greeting or a question about the assistant, "advice" for a
   request for a decision ("Should I appeal…?", "Can you recommend a care
   home?"), everything else to the FAQ, or to a record tool by its phrases
   as before. Advice comes from the rules only: the model rungs may answer
   about, faq or unknown, never advice, so a model cannot decline "how do I
   pay?". The savings rules had read "How much council tax do I pay?" as
   personal tax advice (harmless only because the council pack had no
   advice intent). Traces record the installation's own classifier prompt
   version. Brookfield's evals, before and after, offline: record turns dev
   14/16 and 6/8, held-out 6/14 and 9/10, regression 1/1 and 2/2, no leaks,
   system up and down alike; corpus FAQ 7/9. Identical, with the same
   failing rows. The decline's own cases are unit tests (8 requests, 10
   near-misses), written for the adapter; no labelled council advice set
   exists yet. **Model rung, run 2026-11-26** on local gemma4:12b (free,
   one pass): Brookfield's 82 FAQ, record, guard and resident questions
   plus 9 written for it, each classified with the rules alone and with
   the model. With the council adapter the model changed one answer:
   "thanks" to about (the rules leave it to the FAQ). With the savings
   adapter and the same model, a planning question and "we moved in…
   which band are we in?" went to about, and 7 council tax or bin
   questions to the advice decline, which the council pack now has. Policy, tool authority and the composer's rules are still the
   core's.
6. **Tool binding per platform** (endpoint or data), the mock store moved
   to the savings platforms' folders, the protection rule a domain dataset.
   **Started 2026-11-15** (design and status: `docs/platform-tools.md`): a
   core `record` intent; the domain pack names its record tools (phrases,
   fields, reply wording), the platform binds them; councils have
   `getCouncilTaxBalance` and `getBinDay`, bound for Brookfield in
   `clients/brookfield/tools.json`, called signed and checked against our
   own network, with a fictional records server for local runs and tests.
   The savings tools still read the mock store.
   **Protection rule as domain data, done 2026-11-26:** the deposit
   protection limit, its joint-account basis, the date it took effect and
   the limit it replaced are `domains/savings/protection-rule.json`, checked
   on first use (`loadProtectionRule` in `packages/tools`); a file that fails
   throws, so a coverage answer fails closed. Same values as the code held.
   **Sample data as domain data, done 2026-11-26:** the fictional accounts,
   the partner banks' products and the three built-in passages moved from
   `packages/tools/src/mock-store.ts` to `domains/savings/sample-data/`
   (`accounts.json`, `products.json`, `faqs.json`), each item checked when
   the tools load, and the links between them (every account's product
   exists, unique ids, minimum below maximum, notice days on a notice
   product, a rate history ending at the rate); a file that fails stops the
   API starting. Compared before the move: all 12 accounts and 5 products
   identical. **A platform's own data, done 2026-11-26:**
   `clients/<id>/sample-data/<file>.json` wins over the domain's, file by
   file (the same rule as test profiles), and the links are checked across
   the mix, so a platform's products without the accounts that hold them
   are refused; the installation panel names the files each tool reads.
   Today no savings platform has its own. **Joint holders, done
   2026-11-26 (owner: the platform sends the totals):** store data can carry
   each co-holder's own total per bank, which the coverage check uses and
   never shows; a missing one fails closed (`docs/platform-tools.md`).
   **Savings binding, done 2026-11-26:** a savings platform binds
   `listAccounts` and `listProducts` in its `tools.json`; every savings
   tool then reads that turn's checked data from the platform's system.
   **Interest credited, done 2026-11-26:** a platform may send the interest
   it actually paid in (`interestCredits` with `listAccounts`), which then
   replaces the figures worked out from the rate history.
   Left for fix 6: writes with a confirmation step. A proposal is in
   `docs/platform-tools.md` ("Writes: a proposal"). Decided 2026-11-27:
   the first write is giving notice, confirmed by the customer alone (no
   reviewer), and councils use the same path.
   **Giving notice, done 2026-11-27:** a card of the customer's notice
   accounts from the platform's own data, one signed request per press
   keyed by the write's id, the platform's answer as the result, never
   "done" without it ("Writes, as built"). Tidewell binds it, with a
   fictional platform for local runs (`pnpm records:tidewell`). Notice on
   part of a balance where the bank's product allows it (`partialNotice`),
   within the bank's limits, the part confirmed by the platform's answer.
   **A council's missed bin, done 2026-11-28:** the councils pack's own
   write (`reportMissedBin`) on the same path, its card the collections
   the council's system says may still be reported (`listRecentCollections`,
   its data read), the request naming the collection by its own field.
   Brookfield binds it, with a fictional council for local runs
   (`pnpm records:brookfield`).
   **Approved spreads, done 2026-11-26:** an approved spread used to be
   worked out from the sample data and named the sample products, even on a
   platform that sends its own. It now reads the same platform data as the
   customer's turns (`installationToolBindings`, one per process, shared by
   turns and approvals).
7. **Evals and developer tools by installation** (`--installation`,
   `clients/<id>/datasets`).
   **The Scenario Player must follow the installation (owner, 2026-11-08):**
   the player is core; its question sets are not. Today it offers every set
   in the repository, all savings, whichever installation is served, and
   fills placeholders from the fictional Tidewell whatever the installation
   (`routes/dev-questions.ts`), so on Brookfield it plays FSCS and ISA
   questions at a council. It should offer only the sets of the installation
   (`clients/<id>/questions/`) and of its domain (`domains/<domain>/questions/`),
   fill placeholders from that instance, show a clear empty state when there
   are none, and pick test customers from the domain's profiles. Red-team
   sets written for every domain (injection, personal data) stay shared, in
   `domains/core/questions/`. The same rule applies to every developer tool
   and eval: nothing is specific to one domain unless the domain's own folder
   says so. A test: Brookfield's list contains no savings question.
   **Question sets done 2026-11-13:** the pack's `questions` names its
   folders (savings: the existing eval sets, with Tidewell's names for
   placeholders; councils: `domains/councils/questions`, 12 resident
   questions); `clients/<id>/questions` is added when it exists; an
   installation's own placeholders win. Brookfield is offered no savings set.
   Done 2026-11-22 (docs/scenario-player-loop.md, step 13): the empty state
   in the player, test customers from the domain's profiles (a question
   written for another customer says so, with "Sign in as them"), and shared
   red-team sets for every domain in `domains/core/questions/`.
   **FAQ eval by installation done 2026-11-13:** `pnpm eval:faq-turns
   --installation=<id>` runs `clients/<id>/datasets/faq-turns.jsonl` as that
   installation. Brookfield, first run: 7 of 9 answered fully. Misses, pinned
   in the test and not tuned away: "I live on my own, can I pay less council
   tax?" (the word search shares no word with "single person discount":
   meaning-based search, owner decision on the embedding model), and "Which
   day are my bins collected?" (partially answered, correctly: needs a
   bin-day-by-address tool). Tidewell unchanged: 5 of 5, lookups 3 of 3.
8. **Currency and locale** in the instance.
   **First slice done 2026-11-26:** language (BCP 47), currency (ISO 4217)
   and time zone (IANA) come from the core's default (en-GB, GBP,
   Europe/London), the domain's `locale` in `pack.json` over it, and the
   platform's `locale` in `instance.json` over both (`domain/locale.ts`). A
   value Intl does not know is not used and the installation panel lists it.
   `GET /v1/installation` serves the result. What follows it: record replies
   (money in the currency's own decimals, dates in the language), the record
   and guard scorers (so a reply is scored as it is written), and the web
   app's maintenance banner and "as of" line (the time zone named, "UK time"
   for London). A record sum in any other currency is a broken answer,
   never converted. Both domains set UK values, so nothing a customer sees
   changes today. Left: the savings tools, verifiers and goal form stay in
   pounds on purpose (FSCS and ISA rules are UK rules), and so does the goal
   card (a savings feature). The developer view's timestamps stay as they
   are on purpose: the customer record is in UTC so every developer reads
   the same time, and the live feed uses the developer's own clock.

The developer view's installation panel (roadmap 15): **done 2026-11-06**,
`GET /v1/dev/installation` and the "Installation" panel above the customer
record. It shows the platform and domain folders, the intents and fallback,
the features, the FAQ source and its setup check, the domain's tools with
their data, the live models, the database, Langfuse, the live service
checks, and for every branding value the layer and file it comes from
(platform, domain default, deployment setting). No secret is shown.
