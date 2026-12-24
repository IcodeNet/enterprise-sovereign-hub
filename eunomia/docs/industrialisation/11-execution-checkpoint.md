# E00 execution checkpoint

2026-12-07. Prior baseline commit: `0037f0d833a74a20b7a7be2627f33e427afbf3a4`. Issues #2–13 open; no open PRs at inspection. Existing successful CI runs target `91653e4dfbdc25ebcb28205ac262f2e2f294cd10`, not the industrialisation head.

## Verified findings
- `.github/workflows/ci.yml` is deliberately manual-only for budget reasons. Its verify-eunomia job already covers Node 22, Corepack, .NET 10, frozen install, typecheck, lint, format, build, tests, unified eval gate, Playwright, .NET E2E and Docker builds. Reuse rather than duplicate. Do not re-enable paid triggers without budget approval.
- `.github/workflows/ai-eval-gate.yml` is also manual-only and includes unrelated paid model checks. Do not treat it as a Eunomia-specific gate.
- API package uses Node's test runner with tsx, not Vitest. Preserve existing runner rather than migrate gratuitously. Fastify, pg and zod already present.
- server.ts imports PostgreSQL and file/memory implementations, domain configuration, policy audit, telemetry, rate limiting and readiness. Audit actual selection logic and production fallback before changing persistence.

## Outstanding
Full source audit, grant work-package mapping, native milestones, runtime baseline. Connector exposes workflow reads and reruns but no initial workflow dispatch or milestone creation action. No tests executed in this checkpoint. No claim of readiness.

## Next safe actions
Inspect production store selection and auth route registration; inspect tenant scope in repositories and tool bindings; inspect eval gate prerequisites and offline operation. Record source-specific findings. Use a suitable execution environment for baseline tests. Keep research innovations reserved. Grant eligibility rules and assessment criteria must still be confirmed before submission.

Baseline run and the answers on offline evaluation and route authentication: [12-e00-baseline-gates.md](12-e00-baseline-gates.md).

E05 verifier baseline (the reply checks frozen at a version, with known failures): [15-e05-verifier-baseline.md](15-e05-verifier-baseline.md).

E07 gate pinning (every input of the offline gate fingerprinted, and the gate shown to repeat from a clean state): [16-e07-gate-pinning.md](16-e07-gate-pinning.md).

E06 gateway inventory (how every tool call is authorised, checked, limited and recorded today; the gaps and the next small PRs): [17-e06-gateway-inventory.md](17-e06-gateway-inventory.md).

E10 deployment inventory (images, CI, settings and secrets, health, migrations and release stamping today; dependency audit, SBOM and secret-scan results; the gaps and the next small PRs): [18-e10-deployment-inventory.md](18-e10-deployment-inventory.md).

E11 resilience inventory (time limits, retries and idempotency keys, rate limits and the spend guard, readiness, the server lock, the database pool, caching and what happens when a dependency is down; local latency, load and database-fault measurements; the gaps and the next small PRs): [19-e11-resilience-inventory.md](19-e11-resilience-inventory.md).

E11 draft SLOs (proposed targets for offline and online turns, the public API, readiness and recovery, and throughput per copy, each with its measure, window, how it is measured, why that number and its error budget; draft awaiting owner approval, not in force): [20-e11-slo-draft.md](20-e11-slo-draft.md).

E11 throughput profile (where the API's time goes at 50 parallel connections: CPU profile, event loop, database round trips and wait events, and experiments testing the serialised-writes guess; the next PRs): [21-e11-throughput-profile.md](21-e11-throughput-profile.md).

E12 packaging inventory (the packages and how they are built, the `@eunomia/client` SDK, licence status, versioning and changelogs, install and upgrade documentation, API reference, examples, the command-line scripts and the E10 images; a timed getting-started trial from a fresh worktree; the gaps and the next small PRs): [22-e12-packaging-inventory.md](22-e12-packaging-inventory.md).

E09 admin portal inventory (the staff views that exist today inside the chat page's developer tools, who may use them and where that is checked, partners, platform keys and rotation, the policy audit log and what is not audited, the settings an administrator needs, users and sessions, browser and accessibility tests; the gaps against issue #10 and the next small PRs): [23-e09-admin-portal-inventory.md](23-e09-admin-portal-inventory.md).

E03 tenant isolation inventory (every place data is kept or read today: the 23 PostgreSQL tables, the files kept without a database, memory caches and live state, tools, Langfuse and logs; whose each record is, how reads are limited to the owner, where a read could cross from one owner to another, the threat model rows mapped to them, the tests that already prove isolation; the gaps against issue #4 and a proposed order of small PRs): [24-e03-tenant-isolation-inventory.md](24-e03-tenant-isolation-inventory.md).
