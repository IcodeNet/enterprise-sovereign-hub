# Security threat model

Status: provisional E00 baseline, 2026-12-07. Not a completed audit.

Assets: tenant records, credentials, policy, evidence, audit and model/tool access. Boundaries: browser/API, identity provider, database, model/MCP, telemetry, CI. STRIDE: spoofing -> signed identity; tampering -> versioned policy and audit verification; repudiation -> correlated audit; disclosure -> tenant isolation/redaction; DoS -> quotas/timeouts; elevation -> deny-default scopes. AI-specific injection -> untrusted data boundary and tool authorisation; SSRF -> egress allowlists. Test negative cases and record residual risk; no vulnerabilities claimed without evidence.
