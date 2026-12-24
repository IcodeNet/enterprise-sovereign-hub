# The Scenario Player's contracts

The Scenario Player is the tool in the developer view that plays question sets through the assistant. A person labels each answer, failures are grouped by kind and turned into test cases, and runs are scored and compared ([`scenario-player-loop.md`](scenario-player-loop.md)). It is planned to become a product of its own that can check any assistant, not only Eunomia. A telemetry view (a widget, or a dashboard of its own, that shows what happened in each turn) goes with it.

For that, the player needs two agreements with the assistant it checks. This document writes both down:

1. **The turn contract**: what the player sends for one turn, and what it needs back.
2. **The telemetry contract**: which published span names the telemetry view reads.

Both are types in [`packages/scenario-contract`](../packages/scenario-contract/src/index.ts) (`@eunomia/scenario-contract`), which depends on no other Eunomia package: its own test (`src/contract.test.ts`) reads every file in the package at any depth and fails on any `from`, bare `import`, dynamic `import(` (with quotes or backticks) or `require(` (also `import x = require(`, and also with a comment before the path) of an `@eunomia/` package or of a path outside the package (issues [#209](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/209) and [#205](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/205)). A path built at run time is judged by the part written before its first variable. **Nothing uses them yet.** This is step 1 of the plan in icode-hq, `plans/eunomia-components.md` ("Suggested order"). Step 0, in the same pull request, made the boundary check (`scripts/check-boundaries.mjs`) record today's imports from the player into the rest of Eunomia, so later steps can show the list shrinking ([doc 13](industrialisation/13-e01-extraction-plan.md), "The Scenario Player layer"). Since issue [#209](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/209) it records the other direction too: every import from the rest of Eunomia into a player file is listed in `scripts/eunomia-into-player-baseline.json`, and a new one fails the check, so Eunomia cannot come to depend on the player while it is being moved out. The player's web files all sit in one folder, `apps/web/app/chat/scenario-player/`, and the developer routes that serve the player count as player code. Moving the player behind the turn contract is step 4, and it changes no behaviour while it moves.

Licence: Eunomia is proprietary (`LICENSE`), and so is this package for now. The owner chose open core for the product on 23 December 2026: the player and scoring would be open source, and the release gate, team labelling and hosting paid. The package is written so it can be relicensed or copied out as it is; that is a decision for when the player moves to its own repository.

## 1. The turn contract

Contract version: `0.1.0` (`TURN_CONTRACT_VERSION`). An added optional field raises the minor number; anything else raises the major number.

It is based on what the player keeps today: `TurnSeen` in `apps/api/src/dev/labels.ts` and `RunTurn` in `apps/api/src/dev/experiments.ts`. One function carries it, `TurnPlayer.playTurn(request)`. Each assistant gets one adapter (a small piece of code that turns one interface into another) that implements it; the player calls nothing else. Langfuse experiments work the same way: a "task" function takes one dataset item and returns its output.

### What the player sends (`TurnRequest`)

| Field | What it is |
|---|---|
| `question` | The customer's message, exactly as the question set holds it. |
| `conversation` | Which conversation the turn is in. `{ kind: "new", id }` starts one, with an id the player chooses, so a retry finds the same conversation instead of starting a second. `{ kind: "continue", id }` carries on in the conversation an earlier turn returned, for the second and later turns of a scenario. |
| `playedAs` | Who the turn is played as: `{ customerId }`, a test customer the assistant knows. Labels are carried only to later turns played as the same customer, because the same question can have a different right answer for someone else. |
| `experimentTag` | Optional. The experiment the turn belongs to, so the assistant can tag the turn's trace with it. An assistant that cannot tag traces ignores it; the player still keeps the turn in its own run. |

### What the player needs back (`TurnResult`)

| Field | What it is |
|---|---|
| `conversationId` | The conversation the turn was played in: pass it as `continue` for the next turn. |
| `reply` | The words the customer was shown. |
| `intent` | The route the assistant chose for the question (for example the knowledge-base answer, or one tool's route). |
| `tool` | The tool called, or `null` when none was. `name` is the tool's name; `result` is the card the customer was shown, as a `title` and `rows` of `label` and `value` (for example "Balance" and "£1,200.00"), or `null` when the tool showed no card. |
| `outcome` | How the turn ended, in words that fit any assistant (the next table). |
| `assistantOutcome` | The assistant's own word for the outcome, kept beside `outcome` so nothing is lost (for Eunomia, for example `reply_served`). |
| `traceId` | The id of the turn's record in the assistant's traces, so a label links to what happened. |
| `whatRan` | A free-form record of what the turn ran on, so two runs are never compared as if they ran on the same thing when they did not. The player compares the keys two runs share and names every difference; a key only one run has is shown as unknown on the other run, not as a difference. |

`playTurn` throws only when the turn could not be asked at all (the assistant could not be reached, or refused the caller's key). A turn the assistant answered with a failure comes back with `outcome: "failed"`.

### Outcomes, and how Eunomia's map to them

Eunomia records one of eight outcomes for every turn (`PolicyAuditOutcome` in `apps/api/src/policy-audit/contracts.ts`; the trace and the partner API's `outcome` field carry the same word). Consent is not one of them: a turn that asks for consent is served (`reply_served`) with a consent card beside the reply. So the adapter maps them like this:

| Contract outcome | Meaning | Eunomia today |
|---|---|---|
| `answered` | A reply was served. | `reply_served`, with no consent card |
| `consent_asked` | The assistant asked the customer to agree to something before it answers. | `reply_served` with a consent card (`consentRequest` on the chat route's reply) |
| `approval_asked` | The action needs a person's approval before it goes ahead. | `approval_checkpoint` |
| `passed_to_person` | The conversation was handed to a person (a complaint, or a customer who needs care). | `handed_to_person` |
| `refused` | The message or the reply was blocked, or policy did not allow the action. | `input_blocked`, `output_blocked`, `policy_denied` |
| `failed` | The turn could not complete, and failed closed (it stopped safely instead of guessing). | `turn_failed`, `policy_misconfiguration` |

A change card (a write the customer must confirm, such as giving notice; `writeRequest` on the chat route, `write_request` on the partner API) is served with the reply, so it counts as `answered`, not `consent_asked`: the assistant has done its part, and the customer's Confirm is a separate request (`POST /v1/writes/:writeId/confirm`, or `POST /public/v1/writes/{id}/confirm` for a partner), never a turn. The card itself is not part of this version of the contract.

The player's own seven turn kinds (`turnKind` in `apps/web/app/chat/scenario-player/scenario-player.ts`, read from `SentTurn` in `hooks/useChatTurns.ts`) are finer than the six contract outcomes. Two differ: `not_understood` (an answer whose `intent` is `unknown`), and the split of `refused` into `blocked` (input or output blocked) and `declined` (`policy_denied`). For Eunomia the player rebuilds all seven from `outcome`, `assistantOutcome` and `intent`; for another assistant it has only the six `outcome` values.

### Eunomia's `whatRan` keys

Today's `TurnContext` (`apps/api/src/trace/run-context.ts`) and a run's `code` record give these keys: `mode` (`online` only when a live model wrote the reply, else `offline`), `model`, `fallbackReason`, `classifier` (what routed the turn), `versions` (prompt fingerprints, data version, reply-check version, rule sets and release), `commit`, `uncommitted` (whether the checkout had changes not yet committed), `installation` (which client setup) and `faqSource` (where the knowledge-base step searched).

### How Eunomia's adapter will meet it

Today the player drives the chat page: it calls the page's own send function, signs in as test customers, starts new conversations and waits for the page to redraw (`apps/web/app/chat/hooks/useChatTurns.ts`). The adapter will instead call Eunomia's partner API (`/public/v1`, [`public-api.md`](public-api.md)) through `@eunomia/client`, with a platform key (a secret key issued to one partner) that is granted the test customers:

- `conversation: new` is `client.startConversation({ id, customer_id: playedAs.customerId, channel: "api" })` (`POST /public/v1/conversations`; the same id again returns the same conversation), then the message.
- Each turn is `client.sendMessage(conversationId, { id, body: question })` (`POST /public/v1/conversations/{id}/messages`). Its reply gives `reply` (`body`), `intent`, the assistant's outcome (`outcome`), `traceId` (`trace_id`) and `conversationId` (`conversation.id`). A `handoff` in the reply confirms `passed_to_person`.

What the partner API does not give today, so the adapter cannot meet the whole contract until a later step adds it (each addition is a change to the partner API, reviewed on its own):

- **The tool and its card.** The reply has neither. The trace export (`GET /v1/traces/:traceId`) has the tool's name, but it needs a signed-in user, not a platform key, and has no card rows. Only the chat route's reply has the card (`toolResult`), which is where the player reads it today.
- **Consent asked.** The partner API reply has no consent card, so `consent_asked` cannot be told from `answered` through it.
- **`whatRan`.** The reply carries none of `TurnContext`. The trace export has the model; the rest is kept with the stored conversation, which only the developer routes read.
- **`experimentTag`.** The partner API has no experiment field; the developer chat route tags traces today (`experimentId`).
- **Failed turns.** A failed turn (`turn_failed` and the other kinds in the error catalogue) comes back as an HTTP error (`publicErrorFromCatalogue` in `apps/api/src/routes/public-api.ts`), which `@eunomia/client` throws as `EunomiaApiError`, not as a reply with `outcome: "turn_failed"`. The adapter must catch an error that carries a trace id and return it as `failed`; `playTurn` throws only when the turn could not be asked at all.

## 2. The telemetry contract

The telemetry view reads the **OpenTelemetry GenAI semantic conventions**: the published standard names for the spans (timed steps of a turn) and attributes (named values on a span) that AI systems send. They are still marked "Development", meaning they may change, so one version is pinned (`GENAI_CONVENTIONS` in the package) and only raised on purpose.

### The pinned version: v1.41.0

Pinned: [OpenTelemetry semantic conventions v1.41.0](https://github.com/open-telemetry/semantic-conventions/blob/v1.41.0/docs/gen-ai/gen-ai-spans.md) (spans, and [agent spans](https://github.com/open-telemetry/semantic-conventions/blob/v1.41.0/docs/gen-ai/gen-ai-agent-spans.md)).

Why this one, checked on 23 December 2026: the GenAI conventions have since moved out of the main conventions repository into their own, [open-telemetry/semantic-conventions-genai](https://github.com/open-telemetry/semantic-conventions-genai). In the JavaScript package that publishes the names, `@opentelemetry/semantic-conventions`, version 1.41.1 still holds them as plain experimental names; from 1.42.0 on (1.45.0 is the latest) every `gen_ai.*` name is marked "moved to the OpenTelemetry GenAI semantic conventions repository". So v1.41.0 is the last release in which the names sit in the main repository, and every name below is in it. Repin to a release of the new repository once one is settled; the names are expected to carry over, and the change is one line in the package and this section.

### What Eunomia sends today

Eunomia sends spans to Langfuse (the tracing tool) in two ways: the Langfuse SDK during the turn (`apps/api/src/trace/langfuse-telemetry.ts`: the turn, one span per pipeline step, one per tool call, one "generation" per model request, one per reply check), and one OpenTelemetry trace per finished turn (`apps/api/src/trace/langfuse-sink.ts`). Both use Langfuse's own attribute names (`langfuse.trace.*` and `langfuse.observation.*`). Of the GenAI names, **one** is sent today: `gen_ai.agent.name` (the assistant's name, `EUNOMIA_ASSISTANT_NAME`, default "Eunomia"), on the turn's span from `langfuse-sink.ts`. The Langfuse SDK (6.2.0) writes no `gen_ai.*` names of its own.

### What the widget reads

| Attribute | What it means | Sent by Eunomia today |
|---|---|---|
| `gen_ai.operation.name` | What the span did: `invoke_agent` for the whole turn, `chat` for a model request, `execute_tool` for a tool call. | No |
| `gen_ai.agent.name` | The assistant's name. | **Yes** (`langfuse-sink.ts`) |
| `gen_ai.conversation.id` | The conversation the turn belongs to. | No (sent as Langfuse's session id) |
| `gen_ai.provider.name` | Who ran the model. | No (`langfuse.observation.metadata.provider`) |
| `gen_ai.request.model` | The model asked for. | No (`langfuse.observation.model.name`) |
| `gen_ai.response.model` | The model that actually answered. | No |
| `gen_ai.usage.input_tokens` | Tokens sent to the model (a token is a piece of a word). | No (`langfuse.observation.usage_details`) |
| `gen_ai.usage.output_tokens` | Tokens the model wrote back. | No (`langfuse.observation.usage_details`) |
| `gen_ai.tool.name` | The tool called, on a tool call span. | No (`langfuse.trace.metadata.toolName`, and the tool span's name) |
| `error.type` | Why a span failed (a stable OpenTelemetry name, not a GenAI one). | No (`langfuse.observation.level` and `status_message`) |

So step 3 of the plan (the widget) starts by sending these names beside the Langfuse ones, which changes what the traces hold and is reviewed on its own. The per-stage timings the turn timeline draws today come from the turn progress cards built in the browser (`apps/web/app/chat/model/turn-progress.ts`), not from spans, so those timings must be in the spans before the widget can do without the cards.

### Where the widget reads spans from

Eunomia serves no spans of its own. The widget reads them from **Langfuse's API**, which keeps the spans Eunomia sends it, or from an **OpenTelemetry collector** (a service that receives spans and passes them on) or a store behind one (`SpanSource` in the package). Beside the spans it reads the trace export, `GET /v1/traces/:traceId`. Eunomia's live event stream (`apps/api/src/realtime/event-bus.ts`) stays Eunomia's own and is not part of this contract.

As a dashboard of its own, the widget will also need its own sign-in and roles, a view across customers (today's event stream is one per customer, and trace reads follow the record-access check, which lets a user read only the records they are allowed to see), and a stated rule on what is masked before it is shown.
