# 05. Safety, security and privacy

Mostly `[TODO]`: the external primary sources for this file have not been read yet. Do not treat anything here as settled.

## What we know so far

- `[EXT]` NIST AI RMF 1.0 and the Generative AI Profile NIST-AI-600-1 are the risk-management reference (https://www.nist.gov/itl/ai-risk-management-framework).
- `[EXT]` FCA: existing accountability and governance frameworks apply to AI use (https://www.fca.org.uk/firms/innovation/ai-approach).
- `[PRACTICE]` Suites worth building: prompt injection; PII leakage (direct requests, social engineering, data-subject requests); backend degradation (timeout, 5xx, malformed body, a wrong-shape response with no error rated critical, partial failure).
- `[PRACTICE]` Auth: verify tokens against the issuer, check an explicit account-access rule instead of trusting request parameters, and keep negative auth end-to-end tests. Eunomia already ignores `customerId` in request bodies (see `docs/auth-model.md`).
- `[PRACTICE]` Fail closed when a guardrail or tool result is unavailable or malformed; reserve a token budget before generation; rate-limit per user.

## Pitfalls to design out

- Full user erasure across stores and telemetry must be one operation.
- No public data-store workarounds, even in demos that may become products.
- Regex PII filters are not a complete privacy control.
- Every admin route checks caller identity.

## Eunomia-specific issues

- Online mode sends customer figures to a model provider. A commercial product needs a data-processing decision first (provider terms, region, retention, redaction) before any real customer data is used. `[TODO]`
- Telemetry and Langfuse hold traces. Decide what is stored, redacted and retained, and how deletion requests reach them. `[TODO]`
- Tool permission scoping: a tool may read only the authenticated customer's account. Confirm it holds in the live API. `[TODO]`

## Research queue

OWASP Top 10 for LLM Applications 2025, UK GDPR and ICO guidance on AI and automated decisions, FCA record-keeping and operational-resilience expectations, MCP authorisation guidance.
