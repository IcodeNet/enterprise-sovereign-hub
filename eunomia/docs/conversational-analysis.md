# Making Eunomia more conversational: analysis for discussion

Owner ask, 4 Nov 2026: "I would like Eunomia to be more conversational." This
note is for the discussion on 5 Nov. Nothing in it has been built yet. Each
step is one decision, so we can go through them one at a time.

## Who is who

| Actor | What it does in a turn |
|---|---|
| Customer | Types a message in the chat. |
| Classifier | Names the intent (balance, coverage, products, faq, about, advice, portfolio, simulation, or unknown). |
| Policy layer | Decides what may run for that intent; unknown and advice are refused. |
| Tool | Reads the customer's data and returns evidence rows. |
| Composer | Words the reply from the evidence (online mode only; offline uses fixed templates). |
| Verifiers | Check a model-written reply (figures grounded, joint split explained) before it is served. |

## Step 1: what went wrong with "why should I use you and not someone else?"

- **What happened:** turns 5 and 6 of the conversation on 4 Nov
  (`apps/api/data/conversations.json`, intent `unknown`, no tool) got: "I
  can't answer that safely right now. Let me connect you with a
  specialist..."
- **Why:** the classifier has nine intents. A question outside them is
  `unknown`, the policy layer refuses it, and the refusal uses
  `SAFE_FALLBACK_REPLY` (`apps/api/src/routes/chat-turn.ts:684`,
  `apps/api/src/guardrails/guardrails.ts:147`).
- **The problem:** that wording was written for unsafe replies. On a harmless
  question it sounds alarming ("safely"), offers a specialist nobody needs,
  and ends the conversation.
- **Proposal:** two different replies. An unsafe reply keeps today's wording.
  An unknown but harmless question gets a friendly redirect, for example:
  "That's not something I can help with yet. I can show your balances, check
  your FSCS protection, or compare your accounts with the platform's
  products. What would be useful?"
- **Risk:** low. No new model freedom; only the wording of a refusal changes.

## Measured 4 Nov: how many questions Eunomia understands today

`pnpm eval:coverage` asked all 714 questions in the library, offline, as
customer 001: this repo's datasets plus the 563 questions of the question library
(`packages/evals/data/questions/`). "Answered" means a
reply was served, not that it was right.

| Set | Turns | Answered | Not understood | Declined | Blocked |
|---|---|---|---|---|---|
| FSCS grounding | 14 | 93% | 7% | 0% | 0% |
| Platform FAQ | 100 | 62% | 35% | 3% | 0% |
| Account data (tool accuracy) | 64 | 69% | 31% | 0% | 0% |
| Tone (greetings, feelings) | 93 | 40% | 54% | 3% | 0% |
| Customer-service FAQ | 114 | 38% | 59% | 1% | 0% |
| Behaviour (vague, composite, long) | 25 | 52% | 44% | 0% | 0% |
| Intent routing | 37 | 57% | 41% | 3% | 0% |
| All | 714 | 49% | 43% | 4% | 3% |

Questions it did not understand, for example: "Hi", "Show me a summary of
my savings", "How much of my money is protected if Northfield Bank went
under?", "What's my balance, what products are available, and when does my
fixed term mature?", "How long does it take to withdraw from an Instant
Access account?", "I don't know what to ask." So the gap is not only small
talk: ordinary savings questions and composite questions fall through too.

## Step 2: the questions people ask that have no intent today

Everything outside the nine intents falls to step 1's refusal. The common
cases in ordinary conversation:

| Kind | Example | Proposed handling |
|---|---|---|
| Greeting, thanks | "thanks!", "hi" | A short reply in kind, then one offer. No tool. |
| Follow-up "why?" / "explain that" | "what does that mean?" | Re-word the previous answer from the same evidence (the history is already on the server, roadmap 11). |
| Value question | "why should I use you?" | A fixed answer from true, checkable facts (step 4). |
| Small talk | "how are you?" | One friendly line, then back to savings. |

Each new kind becomes eval rows first (golden and Scenario Player
scenarios), then code, the same rule as for failures.

## Step 3: the tone of the replies themselves

- **Offline mode** uses fixed templates, so every figure comes from the
  evidence. They read like statements: "You have £157,500.00 across 3
  savings accounts. Here's how it's split:".
- **Online mode** lets a model word the reply, under rules: evidence only,
  under 90 words, no advice (`apps/api/src/agent/online-composer.ts`,
  COMPOSE_RULES).
- **Proposal:**
  - Online, the composer gets a voice. Answer first, in plain words. Refer to
    what was said earlier when it matters ("Your Northfield account, the one
    we looked at, ..."). End with at most one natural question instead of
    only pills.
  - Offline, the templates get the same warmth.
  - The verifiers stay exactly as they are, so a warmer reply that invents a
    figure is still not served.
- **Trade-off:** a looser voice gives the model more room to drift. The
  adversarial suite and the grounding check are the guard. We would measure
  before and after (step 5).

## Step 4: answering "why should I use you?" (needs your wording sign-off)

- **What it could say:** only true things Eunomia does, for example:
  - it shows all your savings accounts across banks in one place;
  - it checks your FSCS protection per banking group;
  - every answer shows the evidence behind it;
  - it never recommends a product;
  - a person checks any savings spread before you see it.
- **What it must not do:** say anything about competitors, or make claims it
  cannot prove. UK financial promotions must be fair, clear and not misleading
  (FCA COBS 4.2.1). Comparative claims carry further rules: not checked in
  detail, needs a compliance read.
- **Where it lives:** in the client's own profile (`assistant-profile.ts`),
  because each platform will want its own words (per-client instance).

## Step 5: how we would know it worked

| Measure | Source | Today |
|---|---|---|
| Share of turns classed `unknown` | Traces, intent | Not tracked as a rate yet |
| Thumbs-down with "It didn't answer my question" or "Hard to understand" | Langfuse score `customer_feedback_reason` | Recorded since 4 Nov |
| Grounding and advice failures | Verifier scores, adversarial suite | 0 broken invariants offline |
| Turns per conversation | Conversation store | Available |

A "conversational quality" judge would need calibrating against your labels
first (roadmap 14), so it is not the first measure.

## Recommended order

1. Step 1: split the refusal wording. It is cheap and fixes what you hit.
2. Step 2: greeting, thanks and "explain that", built as evals first.
3. Step 3: the composer's voice, measured before and after.
4. Step 4: the value answer, once you sign off the wording.

## Questions for you

1. Is step 1's redirect wording acceptable, or do you want to write it?
2. In step 3, should Eunomia end replies with a question of its own, or keep
   suggestions as pills only?
3. Who signs off step 4's claims: you alone, or a compliance reviewer?
