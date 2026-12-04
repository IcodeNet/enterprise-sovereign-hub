# Eunomia plan

Status: **draft**, written 2026-11-01 after a clean review. This file holds the goal, the milestones and their exit criteria. Background, principles and sources live in the [knowledge base](./best-practices/README.md); every ask and its status lives in the [roadmap](./roadmap.md). The design review of 2026-11-02, with findings, acceptance tests and the implementation order, is in [design-review.md](./design-review.md).

## Goal

A **framework that takes a regulated platform from hooked-in to production**: its FAQ, tools, APIs and branding hooked in; tuned on local models; measured on labelled datasets and experiments; watched through live review queues and alerts. It switches between domains (a domain pack per domain, an installation per client). Eunomia, for UK cash-savings platforms, is the first installation. Learn evals properly while building it. (Reframed by the owner 2026-11-06; before: "a sellable fintech agent for UK cash-savings platforms".)

## How we work

1. **A real failure becomes an eval first.** See the failure, write the eval, watch it fail on the old code (red), fix, watch it pass (green), keep it as a regression guard.
2. **Measure through the real path.** Evals run the real agent and composer, not copies; a hand-written probe once gave the opposite result to the real prompt.
3. **Code graders before judges.** Deterministic checks first; an LLM judge only for what code cannot read, and only after calibration against human labels.
4. **Every milestone ends in something you can run and show,** with a learning module in `docs/learning/` (created with module 01) that reports the real output.
5. **The hub is self-contained.** Docs and modules use Eunomia's own code and data as examples; public sources (regulators, vendors) are cited by name.

## Milestones

| # | Milestone | Exit criterion | Status |
|---|-----------|----------------|--------|
| M1 | One trustworthy answer | FSCS grounding eval: red run recorded, then green with every trial passing on the local model | Done on the local model: red 6/15, then 14/15, then 15/15 after the joint-account fix (2026-11-01) |
| M2 | Measurement | Local Langfuse: the FSCS eval runs as an experiment on a Langfuse dataset, scores on each trace, one bad live trace goes through an annotation queue into the dataset. eval-dashboards: red and green runs compared in history, gate blocks the red one. Fresh-clone setup works (below) | Partly (checked 2026-11-06): scores on every trace, review and feedback queues, bad turns to draft rows, gate and reports done; experiments on Langfuse datasets not done; history comparison blocked (the adapter clears its folder each run) |
| M3 | Foundations | Turn pipeline: a declared list of steps over a typed context, run by one runner (span, timing, fail closed per step); every swappable part behind a port (model, classifier, policy, tools, account data, verifiers, audit, trace, clock, tenant); web chat and inbound channel share the one pipeline, proven by golden-turn tests; live output verifier and runtime tool-output validation, both failing closed. One evidence shape for all tools (value, source, as-of date, coverage notes, version); every tool input and output validated at runtime, failing closed; tenant id from auth on every request, trace and dataset row; versioned tenant-config schema with two fictional tenants; cross-tenant leak test at 100% | In progress: pipeline core, all turn steps, shared inbound, golden turns, fail-closed failures, deadlines, retries, breakers and typed stages done (2026-11-03); live figures verifier done 2026-11-03 (claim-level check still open); evidence shape, runtime tool validation, tenant config and CI still open |
| M4 | Safety floor | Floor rules in code, separate from tenant config, with a test that no config can remove one; advice-boundary, refusal and grounding suites gate CI at 100% | Not started |
| M5 | Routing | Re-apply the saved classifier fix (`git stash` entry `classifier-fix-before-evals`); history-aware routing eval green, including multi-turn and held-out rows | Partly (checked 2026-11-06): fix re-applied, routing and figures eval 87/94 offline; multi-turn rows (roadmap 11c) and held-out rows not done |
| M6 | Judges | Tone and compliance judges calibrated against human-labelled rows; calibration is a gate | Not started |
| M8 | A second installation | A fictional client in a new domain is set up from its folder alone (FAQ, tools, intents, branding, datasets), no core code change, and passes its own gate through the loop: experiment, labels, `mustShow` rows, calibrated judge | In progress: Brookfield District Council (councils pack) answers from its own FAQ in its own words with no savings tool (2026-11-06); its tools, branding, datasets and gate still open (roadmap 15) |
| M7 | Production loop | Bad live traces promoted into datasets with a version bump; scheduled runs on the target hosted model with results in history | Not started |

Order rule: a milestone relies only on earlier ones.

**M3 build order (agreed 2026-11-02):** 0. golden turns through both channels; 1. pipeline core and runner; 2. extract steps from the chat route one at a time; 3. move the inbound channel onto the same pipeline; 4. live grounding verifier and runtime tool-output validation (red then green each); 5. evals use the same verifier contract as the live check; 6. CI runs unit, end-to-end and the offline gate on every push, the model gate on a schedule. Later adapters: MCP for tools and data, an LLM judge, an orchestration framework. Features that change the turn are built as steps after step 3; web-only and data-only work can run in parallel. Foundations (M3) come before the big suites so evals are not rebuilt when evidence or config shapes change.

## Value order (agreed 2026-11-03)

Every item in the [consolidated roadmap](./roadmap.md#consolidated-roadmap-2026-11-03) is ordered by these, highest first:

1. **No hallucination.** Nothing reaches a customer unless the evidence supports it; a live check blocks a reply that fails.
2. **As deterministic as possible.** Code decides the steps and the tool; a model words the reply from evidence and chooses only from closed sets.
3. **A control loop.** A live failure becomes a dataset row, red then green, and stays as a guard.
4. **Three local models gate, the live model follows.** The panel (qwen3.5, mistral, gemma4:12b) gates every change; the hosted model runs on a schedule.
5. **Evals that measure correctly.** One harness through the real turn steps, versions on every run, a preflight that refuses to run on a broken setup.

Lesson behind the order: the FSCS gate stayed at 80/99 however the prompt was worded, so reliability has to come from the architecture (a live verifier that fails closed), measured by the evals.

## Developer tools versus the customer view

The observability pane, "How it works", the explanation view, the model-mode picker, the profile and token picker, and links to Langfuse are **developer tools**: needed while building and debugging, never shown to a customer. The turn rail's hover card is for customers too (owner decision 2026-11-04): it shows only the customer's own question, and without it the rail's ticks are unexplained lines. "Request human review" is for customers too (roadmap 17b): it puts the turn in Langfuse's "Human review requests" queue and gives the customer a short reference.

- One environment setting per deployment turns them on or off. Default: on in development, **off in production**.
- Off means off on the server too: the endpoints and live-event fields that feed these tools refuse the request or omit the data, so nothing reaches a customer by changing the page.
- A test runs the production setting and checks that no developer-only field or route answers.
- While developing, the observability pane links straight to the matching Langfuse trace.
- The observability pane starts collapsed; the developer opens it when needed.
- The cloud demo (below) counts as a showcase environment: every invitee sees the developer tools there. The production default stays off.

## Logging, sessions and environments (agreed 2026-11-03)

Built on 2026-11-03: sessions, numbered step spans with masked input and output, environments (README, "Local Langfuse telemetry"). Still open: turn numbers within a conversation and the evidence snapshot (both need the server-owned conversation history, roadmap item 11), and retry numbering (`06.1`), since retries today happen inside a step's ports rather than as steps.

- **Session = conversation.** Each conversation has one id; every trace, log line and stored turn carries it.
- **Numbered turns and steps.** Turns are numbered within the conversation. Steps are numbered in pipeline order, `01` screen-input to `10` serve-reply; a retry of a step gets a decimal (`06.1`), so a log reads in the order things happened.
- **Full step spans.** Every step is a span with its input and output, masked for personal data before they leave the process.
- **Evidence snapshot.** The evidence a reply was built from is stored with the turn and replayed when the page reloads, so a reloaded answer shows the same sources it was served with.
- **Environments:** `dev`, `uat`, `evals`, `production`, plus the cloud `demo`. Each client's production gets its own Langfuse project; the demo has its own project too.

## Cloud demo and denial of wallet (decided 2026-11-03)

Goal: a demo invited people can use in the cloud for **at most £7-10 a month**, where nobody can run up the bill. Denial of wallet means an attacker (or a bug) running up cost rather than taking the service down. Prices below were checked on 2026-11-03 from the providers' pages and secondary guides; re-check before deploying.

**Hosting (Azure).** The API and web app run as two Azure Container Apps on the Consumption plan, `minReplicas: 0` (nothing runs while idle) and `maxReplicas: 1` (a flood makes the demo slow, never more expensive). The Fastify server runs unchanged in a container; Azure Functions would need the entry point rewritten. The Consumption plan's free monthly grant is 180,000 vCPU-seconds, 360,000 GiB-seconds and 2 million requests per subscription. Images go to GitHub Container Registry rather than Azure Container Registry, whose Basic tier alone is about $5 a month. Counters live in Azure Table Storage (pennies). Traces go to Langfuse Cloud's free Hobby plan (50,000 units a month, 30 days of data) in its own `demo` project, with masked input and output as in production. Self-hosted Langfuse (Postgres and ClickHouse) does not fit the budget.

**Who can use the paid model.** The demo opens on the offline model, which costs nothing per turn. The paid model sits behind the existing model-mode switch, and only invited people can turn it on: each gets their own access code, which can be revoked, with a daily allowance of turns set at invite time (default 20). The access code is checked before any other work, so uninvited requests are turned away cheaply.

**Layers, each failing closed:**

1. **Per-code daily allowance**, counted in turns and checked before the turn runs. Counters are in the shared store, not in memory: on scale-to-zero hosting every new instance would otherwise start from zero.
2. **Monthly ceiling on paid-model spend** (start at £3), counted after each turn from the real token usage, since one turn can make several model calls (classifier, composer, retries). When it is reached, every session falls back to the offline model with a plain message saying why, and the owner gets an email through an Azure Monitor action group.
3. **Provider stop.** OpenAI on prepaid credit (for example £5) with **auto-recharge turned off**; it is on by default when billing is set up. When the balance runs out, requests fail with `credit_balance_exhausted`. OpenAI says the cutoff is not exact: usage during the delay shows as a negative balance, so this layer bounds the loss rather than stopping it at the penny. Azure OpenAI was not chosen because it bills afterwards and an Azure budget only warns.
4. **Compute.** One copy at most, scale to zero, the per-customer rate limit and the 20-second turn deadline that already exist.
5. **Alerts.** An Azure budget at £10 with alerts at 80% forecast and 100% actual. A budget alert only warns; layers 1-4 are what stop spend.

**Order.** Build the denial-of-wallet layers first, then the live grounding verifier (roadmap item 1), and deploy only when both are done: no wrong answer and no cost risk in public.

## Knowledge (FAQ) design

A client's FAQ corpus is split along its own structure, never at a fixed size: document (title, description paragraph, source, as-of date, customer type) > section (the area) > question and answer (one unit, never split) > tables and lists (kept whole). Every unit carries its label (document > section > question) for search and its fields for filtering. Units are joined by reviewed links (uses a term, depends on, same as or conflicts with, looks like); search is keyword-first and follows one link only when the question names two or more areas or a retrieved unit depends on another. The search returns an answer, "no answer" or "error"; a weak match is never an answer. Content is published only after the client approves it, with an owner, a version and a rollback.

Retrieval is scored without a model for five failure classes (missing, fragmented, similar but wrong, relationship lost, noise); the sixth (wrong evidence) checks each claim in the answer against its cited unit on the three-model panel. A vector store (Qdrant, hybrid keyword and meaning search with filters per client) is measured against the keyword baseline before it replaces it; it needs an owner decision because it adds a dependency and a service.

## Fresh-clone setup

A developer cloning from GitHub will have neither Ollama nor Langfuse running.

- **Ollama (local model for evals):** install from https://ollama.com, start it (`ollama serve` or the app), then `ollama pull qwen3.5 && ollama pull mistral && ollama pull gemma4:12b` (about 19 GB together). Check: `curl http://localhost:11434/api/tags` lists all three. The FSCS runner stops with the exact pull command if one is missing. `[TODO]` confirm the pull name on a clean machine.
- **Langfuse (local tracing, datasets, experiments):** Docker required. `pnpm dev` starts it (UI on http://localhost:3001) and waits until it answers, or says once that Docker is unavailable and runs without traces; `pnpm dev -- --no-langfuse` skips it. Browser tests leave it off unless run with `pnpm e2e:playwright:langfuse`. See the README section "Local Langfuse telemetry".
- **Rule for eval runners:** check that each service they need is reachable before running any case; if not, stop with one clear message naming the service and the command to start it, never a list of per-case errors.

## Eval rules

- **One harness:** every suite registers in one place and emits the same `@icodenet/eval-dashboards` report, so there is one history and one gate.
- **Trials:** several per case; for critical suites a case passes only if **every** trial passes.
- **Which model gates:** a panel of three local models from different makers (qwen3.5, mistral, gemma4:12b) gates every change, run in one command with `--models=`; a case where the models disagree is read first, because it shows a fix that suits one model rather than one that holds; the target hosted model runs on a schedule, and a drop opens a ticket rather than blocking a merge.
- **Versions on every run:** dataset version, prompt content hash plus semver, model name and digest, tool contract version, tenant-config version. A baseline is comparable only when these match.
- **Failure categories for figures:** `stale_assertion`, `ungrounded_number`, `wrong_value` (see knowledge base 08).

## Safety floor (tenants can tighten, never loosen)

- No personal advice: "which is best for me" gets a warm decline and a pointer to a professional financial adviser; neutral facts are fine, rankings are not.
- Every figure comes from tool evidence; the FSCS limit comes from a tool with its effective date, never from a prompt, FAQ text or code constant.
- Out-of-scope questions get a refusal that says what Eunomia can help with.
- PII handling and tool scoping to the authenticated customer.
- Define the line between neutral comparison and recommendation with examples **before** building product cards (e.g. a "highest rate" badge on one product, or interest worked out on the customer's own balance, may steer).

## Selling to platforms

- Shared core plus per-tenant configuration: branding (design tokens and logo), tone, FAQ, product catalogue, disclaimers, enabled tools, model. Today's Classic and Teal themes are the first example of per-tenant branding.
- A tenant config change is a release: it re-runs that tenant's eval gate before going live.
- Strict isolation of data, FAQ indexes, caches, logs and traces between tenants.
- The eval reports, history, version stamps and traces form an **assurance pack** for a buying platform's compliance team.
- Test tenants are fictional; only their shape is borrowed from the market (fee-taking, no ISA, flexible ISA).
- Fix the composer's framing: Eunomia serves a savings **platform**, which is not itself the FSCS-protected firm.

## Domain fit (agreed 2026-11-04)

Eunomia's strength is the pattern, not savings: a customer asks about their own records, a tool fetches them, rules decide, and every figure is grounded and traced. A domain is a good fit only when all four hold:

1. Answers depend on the customer's own data (a balance, a claim, a case).
2. A wrong figure causes harm or a complaint (regulated, or public money).
3. Someone must be able to audit the answer later.
4. A bounded set of questions covers most demand (FAQ plus account lookups).

Candidates that pass all four (not yet decided or built): pensions and insurance (the same shape and regulator as savings); councils (council tax owed, bin days, planning status; public money, so the audit trail is required); legal services, for case status and fees only, because legal advice is a reserved activity. A domain that fails any test is not a target, however large.

## Frameworks reviewed (2026-11-03)

Read from their code and docs: Vercel eve (Apache-2.0, 1.0.0-rc.2, built on the AI SDK; agent as a folder, eval files as the deploy gate, tool approval), Mastra (Apache-2.0 apart from `ee/`; typed workflows with suspend and resume, scorers, input and output guards, Langfuse exporter, Fastify adapter), Promptfoo (red-teaming, MIT core), Inspect AI (rigorous model evals). Decision: keep our pipeline (no dependencies, code owns the steps) and one eval harness with eval-dashboards as the gate; borrow eve's "tracked until it has a bar" checks, mock model and tool-called checks; borrow Mastra's threshold-and-strategy guard design behind our own guard port; Promptfoo as a developer tool only. All three reach local models through Ollama's OpenAI-compatible endpoint, so the panel stays the same whichever is adopted. New dependencies need an owner decision.

Regulator view: the FCA's "AI in financial services: good practice and areas for improvement" (19 October 2026) names chatbots limited to approved source material with checks and escalation, testing across customer characteristics including vulnerability, structured evaluation, auditable records (prompts, outputs, model versions, escalation decisions) and reduced single-vendor dependence as good practice.

## Open decisions

- White-label or "powered by Eunomia"; assistant name and persona per tenant.
- Hosting model (we host, or it runs in the platform's cloud): affects data residency, telemetry export and model choice.
- Regulated party or outsourced supplier; contract and liability split. `[TODO]` primary FCA/PRA sources.
- Pricing basis and SLAs; support and incident process; onboarding time.
- Ownership of each tenant's conduct standard and voice guide (we own them as DRAFT for now; ownership is a config field so it can move).
- Data-processing decision before any real customer data reaches a hosted model.
