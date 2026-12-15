# Acceptance criteria

Status: provisional E00 baseline, 2026-12-07. Not a completed audit.

Issue-specific criteria in #2–13. Global: all critical tests pass, zero cross-tenant access and unauthorised executions, no high/critical unresolved security findings, backward-compatible API, documented reproducible evidence. Proposed critical governance branch coverage >=90%. Baseline commands from package.json: pnpm install --frozen-lockfile; pnpm lint; pnpm typecheck; pnpm test; pnpm build; pnpm e2e:playwright; pnpm eval:preflight; pnpm eval:gate. Inspect prerequisites and avoid paid model calls without budget. Results for 12a5548 are in [12-e00-baseline-gates.md](12-e00-baseline-gates.md).
