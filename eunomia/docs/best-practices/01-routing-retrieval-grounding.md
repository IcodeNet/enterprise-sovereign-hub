# 01. Routing, retrieval, refusal and grounding

Applies to two real Eunomia failures: the router trusted one keyword and ran a personal tool for a general FSCS question; and a live model quoted a stale FSCS limit because the evidence lacked the real one (see 08).

## Principles

1. **Use the simplest design that works.** `[EXT]` Anthropic, "Building effective agents": find the simplest solution and add complexity only when needed; predefined workflows give predictability for well-defined tasks. For a regulated product the default is deterministic routing and tools, with a model that only words approved evidence. Model-driven tool use needs a written justification and its own evals.
2. **Routing is a first-class, separately evaluated step.** `[EXT]` Anthropic lists routing as a core workflow pattern. `[PRACTICE]` Record route, mode and confidence in telemetry, and test routing accuracy on its own. Eunomia already records intent and classifier per turn on the Observability card.
3. **Call APIs directly before adopting a framework.** `[EXT]` Anthropic warns frameworks add abstraction that hides prompts and responses.
4. **Refuse rather than improvise.** `[PRACTICE]` When evidence is weak, answer "I can't find that" and say what Eunomia can help with, instead of guessing. Two forms: a three-way FAQ gate (answer / ambiguous / no answer) and a retrieval-score threshold checked before any model call. `[TODO]` confirm against external guidance and the Consumer Duty communication outcome (see 02).
5. **Evidence is a contract.** `[PRACTICE]` Every tool and FAQ hit returns one evidence shape (value, source, as-of date, why included, what is not covered) so replies can be checked against it. Detail and the FSCS example in 08.
6. **Cite only sources actually used.** `[PRACTICE]` `[TODO]` decide the customer-facing citation format.

## Decisions for Eunomia

- D1. The classifier sees recent turns (last 4 to 6, trimmed). Follow-up and correction shapes ("no", "and", "what about") lower regex confidence so a model decides. Status: agreed in principle.
- D2. A weak single keyword never auto-routes to a personal-data tool. Personal-data tools need a personal cue ("my", "I have") or a model-confirmed intent. Status: proposed.
- D3. Out-of-corpus and out-of-scope questions get a refusal that says what Eunomia can help with. Status: agreed.
- D4. Thresholds (regex confidence, FAQ score) live in a versioned file with quality floors and are re-checked after any corpus change. Calibrate on a question set large enough to mean something; a tiny tuning set gives false confidence.
- D5. Retrieval design for a large, versioned, multi-source corpus (reranking, freshness, source authority) needs its own research. `[TODO]`

## Metrics `[PRACTICE]`, validate before adopting

Routing accuracy (exact match) with a held-out set and a `phrasing` split; context precision and recall; refusal accuracy; unnecessary tool calls; wrong-route rate with severity (personal data shown for a general question is high).
