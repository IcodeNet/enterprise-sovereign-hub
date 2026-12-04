# Governance inventory (model and tool controls)

This file is the in-repo inventory for Eunomia runtime capabilities.

It tracks:
- control ID,
- owner and accountable override role (for example, a risk reviewer who can block a release),
- purpose and risk class,
- current validation status (for example, tests plus `pnpm eval:run` gate),
- evidence linkage,
- review cadence and sign-off status.

## Runtime capability inventory

| Control ID | Capability | Type | Owner | Accountable override role | Purpose | Risk class | Validation status | Evidence link | Review cadence | Last sign-off |
|---|---|---|---|---|---|---|---|---|---|---|
| JEV-CTRL-001 | Deterministic intent fallback | Model-routing logic | API engineering | Engineering manager | Keep chat deterministic when model endpoint is unavailable | Medium | Automated tests + `pnpm eval:run` gate | `packages/evals/src/suite.test.ts`, `pnpm eval:run` | Weekly | Pending reviewer sign-off |
| JEV-CTRL-002 | OpenAI intent classifier (optional) | External model adapter | API engineering + risk reviewer | Risk reviewer | Improve intent classification quality when configured | High | Feature-flagged, fallback required, eval gate required before release | `apps/api/src/agent/intent-classifier.ts`, eval gate output | Weekly + before release | Pending reviewer sign-off |
| JEV-CTRL-003 | `getAccountDetails` | Tool | Data/tools owner | Compliance reviewer | Retrieve customer account balances in customer scope | High | Unit tests + route integration tests | `packages/tools/src/eunomia-tools.test.ts`, `apps/api/src/routes/chat.test.ts` | Weekly | Pending reviewer sign-off |
| JEV-CTRL-004 | `getFscsCoverage` | Tool | Data/tools owner | Compliance reviewer | Compute protected vs uncovered savings exposure | High | Unit tests + deterministic fixture checks | `packages/tools/src/eunomia-tools.test.ts` | Weekly | Pending reviewer sign-off |
| JEV-CTRL-005 | `getAvailableProducts` | Tool | Product/data owner | Product reviewer | Return eligible savings products | Medium | Unit tests + route integration tests | `packages/tools/src/eunomia-tools.test.ts`, `apps/api/src/routes/chat.test.ts` | Weekly | Pending reviewer sign-off |
| JEV-CTRL-006 | `searchFaq` | Tool | Content owner | Support lead | Answer policy/product FAQs from scoped corpus | Medium | Unit tests + route integration tests | `apps/api/src/routes/chat.test.ts` | Weekly | Pending reviewer sign-off |
| JEV-CTRL-007 | `getPortfolioOptimisation` | Tool | Portfolio strategy owner | Risk committee delegate | Produce constrained allocation proposal from consent + risk profile | High | Consent/risk precondition tests + eval gate | `packages/tools/src/eunomia-tools.test.ts`, `packages/evals/src/eval-cases.ts` | Weekly + pre-release | Pending reviewer sign-off |
| JEV-CTRL-008 | Approval checkpoint workflow | Control | API engineering | Reviewer role | Human approval before simulation execution | High | API route tests + .NET E2E coverage | `apps/api/src/routes/approval.test.ts`, `e2e/Eunomia.E2E.Tests/*` | Weekly | Pending reviewer sign-off |
| JEV-CTRL-009 | Trace registry + challenge intake | Control | API engineering + support ops | Support operations manager | Customer challenge intake tied to customer-owned trace IDs | High | API route tests + auth scope checks + Playwright challenge flow | `apps/api/src/routes/challenge.test.ts`, `tests/playwright/auth-and-chat.spec.ts` | Weekly | Pending reviewer sign-off |
| JEV-CTRL-010 | Challenge review disposition route | Control | Support ops + reviewer team | Reviewer lead | Reviewer status transitions (`open`/`in_review`/`closed`) with reviewer notes | High | Reviewer-role route tests | `apps/api/src/routes/challenge.test.ts` | Weekly | Pending reviewer sign-off |

## Accountability mapping rules

- High-risk capabilities must have:
  - named owner,
  - named accountable override role,
  - explicit test evidence references.
- Any high-risk capability with failed eval gate is release-blocking.
- Challenge submissions must be trace-linked to authenticated customer scope and retained for reviewer follow-up.

## Current scope note

This inventory is the baseline production-control artifact for the demo.
It is explicit about what is implemented now and what is not present in this demo.
