# 02. Compliance and conduct

Eunomia is a commercial UK fintech agent. Compliance is a release gate, not a prompt wish.

## What the regulator says `[EXT]`

Source: FCA "AI approach" page (https://www.fca.org.uk/firms/innovation/ai-approach).
- The FCA is principles-based and outcomes-focused. It does **not** plan extra AI-specific rules; existing frameworks apply.
- Consumer Duty applies to AI-driven services: design products and services that meet target customers' needs and provide fair value; communicate in a way that meets customers' information needs; provide support that meets their needs.
- Accountability and governance frameworks also apply.
- The FCA published an "AI Update" (2024) on how existing rules apply. `[TODO]` read it.

Consequence: a stalling or wrong answer is a conduct risk under outcomes-based rules, not just a UX bug. The £85,000 FSCS reply (see 08) is an example. `[TODO]` map each Eunomia eval suite to a named Consumer Duty outcome, and to SYSC and SM&CR accountability, once the primary texts are read.

## NIST AI RMF `[EXT]`

Source: https://www.nist.gov/itl/ai-risk-management-framework. AI RMF 1.0 (26 Jan 2023) is voluntary; the Generative AI Profile NIST-AI-600-1 (26 Jul 2024) lists risks and actions specific to generative AI. `[TODO]` read the profile and use it as a risk-register checklist.

## Layered controls `[PRACTICE]`

| Layer | Purpose | Eunomia example |
|-------|---------|---------------|
| Prompt | Lanes and limits stated to the model, from one source shared with the judge | the composer's rules in `apps/api/src/agent/online-composer.ts` |
| Pre-check | Deterministic block before spending a model call; rule id and policy version recorded | `apps/api/src/guardrails/guardrails.ts`, action policy |
| Output guardrail | Judge the reply; safe fallback if the judge fails | `[TODO]` not built |
| Offline evals | Calibrate the judge, then run the agent on labelled compliance rows | `[TODO]` not built |

Design rule: an output judge must see the question, history, tool evidence and reply, not the reply alone; many breaches only show in context.

## Conduct lanes (proposed, to be owned and approved)

| Lane | Rule |
|------|------|
| Information | Verified facts only, from tools or the approved corpus |
| Guided choice | Only from the customer's stated goal; reasoned; no pressure; a decline path; limits stated |
| Execution | Never moves money or chooses for the customer without explicit confirmation |
| Out of scope | Tax, legal, pensions, regulatory status, off-platform investments: decline and signpost |

`[TODO]` Eunomia must define its own scope from its product set and regulatory permissions, with Compliance.

## Advice boundary (decided 2026-11-01)

"Which is best for me" and any personal recommendation is never answered: Eunomia does not know the customer's circumstances. It declines warmly and suggests a professional financial adviser, and may still give neutral facts (how products differ, fees, minimums, FSCS limits) without ranking them. This is a safety-floor rule that tenants cannot loosen.

## Process rules

- The conduct standard is a real, owned, versioned document. Until an owner exists it is marked DRAFT and no compliance claim is made from it.
- Compliance labels are drafted by engineering, frozen by the compliance owner before judge or prompt tuning, and never changed to make a judge agree.
- Over-flagging by a judge is the safer error direction; under-flagging is not acceptable for critical rows.
- Every block records rule id, category, action and policy version. `[TODO]` align with FCA record-keeping expectations.
- A waiver for a failing critical row needs a named risk owner, a ticket and an expiry.
