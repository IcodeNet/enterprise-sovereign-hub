# Eunomia E2E README

## Problem

A chatbot demo can look correct even when the real product flow is broken.

In this repo, Eunomia is not only one API function. It is a full path:
- user request,
- auth and policy checks,
- agent + tools,
- response delivery.

Most production failures happen between these parts, not inside one small function.
That is why unit tests alone are not enough.

## Concepts (simple English)

### E2E test
E2E (end-to-end) test means: test the full user journey across real boundaries.

Example:
A customer asks a question in chat, Eunomia checks policy, calls tools, and returns an answer.
The test passes only if the full journey works.

### Black-box test
Black-box means: test through public HTTP endpoints only.
No internal imports. No direct function calls into API internals.

Example:
The .NET test client calls `POST /v1/chat` and checks the HTTP response body and headers.

### Separate verification runtime
Verification runs in a different runtime from the API.
Here, Eunomia API is Node/Fastify, and E2E tests are .NET.

Why this matters:
If both app and tests run in the same runtime with shared internals, tests can miss real integration failures.

## Topology (what each part does)

1) Eunomia API (Node/Fastify)
- Main agent runtime.
- Auth, guardrails, policy, tools, approvals.

2) Web/UI (Next.js)
- User chat surface.
- Shows responses and tool-related results.

3) E2E layer (.NET)
- AppHost: scenario runner/orchestration.
- BlackBox: HTTP client + contract checks.
- Harness: environment wiring for scenarios.
- Tests: assertions on user-visible behavior.
- Mock: optional simulator for harness-only dependency testing.

Key rule:
- Real services for runtime behavior.
- Mocks only inside explicit test-harness paths.

Current scope (important):
- This E2E layer is currently a focused smoke-contract harness for core Eunomia paths.
- It is not currently a full distributed production harness for every failure mode.
- Additional scenarios are not present in this demo (for example, deeper SSE reconnect/failure coverage, deeper approvals lifecycle coverage, and recovery-path coverage).

## Projects in this folder

- Eunomia.E2E.AppHost
- Eunomia.E2E.BlackBox
- Eunomia.E2E.Harness
- Eunomia.E2E.Tests
- Eunomia.E2E.Mock

## Step-by-step run guide

Run from repo root unless noted.

### 1) Build E2E solution
Command:
`dotnet build eunomia/e2e/Eunomia.E2E.sln --configuration Release`

Expected output (short):
- Build succeeded.

What this proves:
- .NET E2E projects compile and references are valid.

### 2) Run E2E tests
Command:
`dotnet test eunomia/e2e/Eunomia.E2E.sln --configuration Release --no-build`

Expected output (short):
- Passed! ... Total: 2

What this proves:
- Public API contracts hold under test scenarios.

### 3) Run mock service (harness-only scenarios)
Command:
`dotnet run --project eunomia/e2e/Eunomia.E2E.Mock/Eunomia.E2E.Mock.csproj`

Expected output (short):
- Now listening on: http://localhost:5099

What this proves:
- Optional external dependency simulator is available for harness tests.

### 4) Run AppHost scenario against API
Precondition:
- API running on `http://localhost:8787`

Command:
`dotnet run --project eunomia/e2e/Eunomia.E2E.AppHost/Eunomia.E2E.AppHost.csproj`

Expected output (short):
- Running Eunomia E2E AppHost against http://localhost:8787
- Intent=portfolio; Tool=getPortfolioOptimisation; ...

What this proves:
- External scenario runner can drive Eunomia through real API boundaries.

## Playwright browser E2E

### 1) Install browser runtime (one-time)
Command:
`pnpm --dir eunomia e2e:playwright:install`

### 2) Run browser E2E
Command:
`pnpm --dir eunomia e2e:playwright`

Expected output (short):
- 16 passed
- Includes: chat success, invalid token rejection, blocked/approval states, SSE connected + turn lifecycle events,
  human-review challenge action, network-failure messaging, and adaptive prompt-pill behavior.

What this proves:
- Browser + API integration works for key user flows.

## Environment variables

- `EUNOMIA_E2E_API_BASE_URL` (default: `http://localhost:8787`)
- `EUNOMIA_E2E_CUSTOMER_TOKEN` (default: `demo-customer-001`)

## Common failure and fix

Failure:
- `dotnet test` fails because API URL or token is wrong for integration scenarios.

Fix:
- Set env vars explicitly:
  - `export EUNOMIA_E2E_API_BASE_URL=http://localhost:8787`
  - `export EUNOMIA_E2E_CUSTOMER_TOKEN=demo-customer-001`
- Rerun tests.

## What a new reader should understand after this

- Why E2E is required for regulated/fintech-style agent systems.
- Why black-box verification gives more reliable confidence than in-process checks.
- How Eunomia separates runtime behavior from independent verification.
- How to run and interpret both .NET and browser E2E checks.

## Related detail guide

For setup responsibilities and deeper role-by-role notes, see:
- `e2e/SETUP-ROLES-BEST-PRACTICES.md`
