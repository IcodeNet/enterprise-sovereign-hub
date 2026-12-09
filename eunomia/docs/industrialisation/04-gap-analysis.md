# Gap analysis

Status: provisional E00 baseline, 2026-12-07. Not a completed audit.

E01 remaining domain coupling per installation-extraction; revalidate stale findings. E02 OIDC absent in inspected auth; E03 tenant scope not present in AuthenticatedUser; E04 policy lifecycle/UI unverified; E05 known limitations in roadmap, reserve novel methods; E06 MCP protocol and egress enforcement unverified; E07 existing gates require reproducibility; E08 PostgreSQL and chain assets require restore/concurrency verification; E09 admin capability unverified; E10 CI/Docker present, production IaC unverified; E11 resilience modules present, SLOs unmeasured; E12 OpenAPI/setup present, distribution/upgrade unverified. Absence from inventory is not proof of absence.

Update (9 Dec 2026, E08): restart and restore now have a test with a real database (`apps/api/src/shared/restart-restore.test.ts`, PR #27): a goal and the policy audit log survive a server restart, and a table-by-table copy into a fresh schema serves the goal and verifies the audit log against an anchor taken before the copy. Concurrency: see the next update.

Update (9 Dec 2026, E08): tenant isolation now has a test (`apps/api/src/shared/tenant-isolation.test.ts`, PR #28): a second signed-in customer cannot read or act on the first customer's trace, conversation, challenge, approval, write request, goal or feedback, on files and on PostgreSQL. Not yet covered by it: the realtime event stream and the partner API (`/public/v1`), which check ownership in their own code.

Update (9 Dec 2026, E08): concurrency now has a test with a real database (`apps/api/src/shared/database-concurrency.test.ts`): two servers acting at once on one database keep the policy audit log one unbroken chain, goal versions and conversation turn numbers without gaps or repeats, the daily turn limit and monthly spend total exact, and an approval decided and run once. It found one real fault, now fixed: two servers starting together on an empty database collided while creating tables, and one failed to start; every store now creates its tables under one shared lock (`apps/api/src/shared/postgres-migrate.ts`).
