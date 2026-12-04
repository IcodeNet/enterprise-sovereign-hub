# 03. Tone of voice

For a fintech agent, tone is part of fair treatment and clear communication, so it is measured and gated like any other dimension.

## External anchor `[EXT]`

FCA "AI approach" page: Consumer Duty requires firms to communicate in a way that meets customers' information needs and to provide support that meets their needs. `[TODO]` read the consumer-understanding outcome and the FCA's testing and monitoring expectations to make this measurable.

Anthropic, "Demystifying evals for AI agents": for conversational agents the quality of the interaction is part of what is evaluated, usually via a state check, transcript constraints and an LLM rubric for tone; rubrics should be calibrated against human judgment.

## Candidate voice principles `[PRACTICE]`, adopt only after Eunomia defines its own voice

- Respect the customer's time; answer first; state a limitation before the workaround.
  Example: "You have £157,500 across 3 accounts" before the breakdown.
- Measured, not cold; plain language at high-stakes moments (protection limits, losses, distress).
- Customer-facing words, not internal ids: "Northfield Bank · One-Year Fixed Saver", not `northfield-bank (one-year-fixed)`.
- Show trade-offs, do not issue verdicts; never overstate certainty.
- Clarify sparingly; scannable by default.
- Never promise work the agent cannot do ("let me find that, one moment") and then stop.

## How to measure

1. **Deterministic checks first:** banned stalling phrases, the reply starts with the answer, length bounds, no unsupported promises of future action. Gate stalling at 100%.
2. **A tone judge for the rest,** with a rubric that defaults to pass, must name a specific principle to fail, and states what it must not judge (facts, compliance and routing belong to other checks).
3. **Calibrate against human-labelled examples** before trusting the judge. `[TODO]` decide whether a calibration drop blocks a release.
4. **Persona and situation cases:** frustration, distress or vulnerability, ambiguity, validation-seeking, jargon, long answers.

## Open decisions

- Eunomia brand voice: who owns it, and where is it written? Per tenant (see the commercial goal) it becomes tenant configuration.
- Vulnerable-customer handling: tone changes and escalation. `[TODO]` read FCA vulnerable-customer guidance (FG21/1).
- Closing offers and positive-reinforcement policy.
