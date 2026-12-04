# Eunomia best practices (working knowledge base)

Status: **draft.** Eunomia is a commercial fintech agent for UK cash-savings platforms. These files hold what we have learned and decided, so planning is not lost between sessions. Everything here is self-contained: examples use Eunomia's own code and data.

## How to read these files

Every statement carries one of three tags:

| Tag | Meaning |
|-----|---------|
| `[EXT]` | Read from a named public source (regulator, standards body, vendor documentation). |
| `[PRACTICE]` | An engineering practice we have chosen to try. Treat it as a hypothesis until a Eunomia eval or decision backs it. |
| `[TODO]` | Believed to matter but not yet researched or verified. Do not rely on it. |

Step-by-step lessons showing how these were found, with real red and green runs, are in [../learning/](../learning/README.md).

Rule: a practice becomes a Eunomia requirement only when it has an `[EXT]` source, a passing Eunomia eval, or a written decision.

## Files

| File | Topic |
|------|-------|
| [01-routing-retrieval-grounding.md](./01-routing-retrieval-grounding.md) | Intent routing, retrieval, refusal, grounded replies |
| [02-compliance-and-conduct.md](./02-compliance-and-conduct.md) | FCA obligations, conduct lanes, layered controls |
| [03-tone-of-voice.md](./03-tone-of-voice.md) | Tone as a measurable, gated dimension |
| [04-evals-and-gates.md](./04-evals-and-gates.md) | Eval design, graders, datasets, release gates, tooling |
| [05-safety-security-privacy.md](./05-safety-security-privacy.md) | Injection, PII, auth, degradation, audit |
| [06-personas-and-test-data.md](./06-personas-and-test-data.md) | Customer personas and conversations for tests and evals |
| [08-evidence-contract-and-tool-schemas.md](./08-evidence-contract-and-tool-schemas.md) | Evidence as a contract, runtime schema validation, the FSCS grounding eval |

## External sources read so far

- Anthropic, "Building effective agents" and "Demystifying evals for AI agents" (anthropic.com/engineering).
- FCA, "AI approach" (fca.org.uk/firms/innovation/ai-approach).
- NIST AI Risk Management Framework and the Generative AI Profile NIST-AI-600-1 (nist.gov).
- FSCS, "What we cover" and the protection checker (fscs.org.uk), read 2026-11-01.
