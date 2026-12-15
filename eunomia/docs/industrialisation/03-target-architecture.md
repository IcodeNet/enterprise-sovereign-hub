# Target architecture

Status: provisional E00 baseline, 2026-12-07. Not a completed audit.

ADR-001 proposed: modular monolith first; retain pnpm workspace and Fastify API, existing web app and domain/client packs. OIDC adapter behind IdentityResolver; tenant context from trusted identity; scoped repositories and PostgreSQL RLS defence in depth. Versioned policy and tool gateway before execution; existing evidence verification before response; audit and Langfuse telemetry with redaction. Azure Container Apps first, private OCI deployment alternative. Preserve public API and legacy demo only in explicit non-production profile. Validate boundaries before extraction.
