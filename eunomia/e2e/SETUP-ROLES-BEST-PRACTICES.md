# Eunomia E2E setup, roles, and best practices

## Problem

A local demo can look fine while real production flow is broken.

In fintech-style systems, failures often happen between components:
- auth token and headers,
- API contracts,
- process boundaries,
- environment wiring.

Unit tests alone do not catch enough of that boundary risk.

## What this document teaches

This guide explains:
1) why the .NET E2E layer exists,
2) what each project in `e2e/` owns,
3) how to run it,
4) how to extend it safely.

## Core concepts (simple English + examples)

### 1) Black-box testing
Black-box means: test Eunomia through public HTTP endpoints only.

Example:
Call `POST /v1/chat` and check response body/headers.
Do not import API server internals into test code.

### 2) Independent runtime gate
Independent runtime means tests run in a different stack from the API.

Example:
Eunomia API runs in Node/Fastify.
E2E verification runs in .NET/C#.

Why this matters:
A separate runtime catches integration failures that same-runtime tests can hide.

### 3) Scenario orchestration
Scenario orchestration means one place controls test setup inputs and execution order.

Example:
Harness reads env vars, builds one scenario, calls BlackBox client, and returns structured results.

## Diagram 1: high-level topology

```mermaid
flowchart LR
  U[User / Operator] --> W[Web UI Next.js]
  W --> A[Eunomia API Fastify]
  A --> T[Tools + Policy + Guardrails]

  H[.NET E2E Harness] --> B[BlackBox HTTP Client]
  B --> A
  X[.NET E2E Tests] --> H
  P[.NET AppHost Runner] --> H
  M[.NET Mock Service optional] -. harness-only .-> H
```

Read this as:
- top row is product runtime,
- bottom row is verification runtime.

## Diagram 2: dependency ownership in `e2e/`

```mermaid
flowchart TD
  AppHost[Eunomia.E2E.AppHost] --> Harness[Eunomia.E2E.Harness]
  Tests[Eunomia.E2E.Tests] --> Harness
  Harness --> BlackBox[Eunomia.E2E.BlackBox]
  Mock[Eunomia.E2E.Mock]:::opt

  classDef opt stroke-dasharray: 5 5;
```

Rule:
- AppHost and Tests may use Harness.
- Harness may use BlackBox.
- Mock stays standalone.

## Project roles (who owns what)

### 1) `Eunomia.E2E.BlackBox`
Purpose:
- HTTP contract client for Eunomia endpoints.

Key file:
- `e2e/Eunomia.E2E.BlackBox/EunomiaApiClient.cs`

Current behavior:
- `HealthAsync()` -> `/health`
- `ChatAsync()` -> `/v1/chat` with Bearer auth and typed request/response models

### 2) `Eunomia.E2E.Harness`
Purpose:
- scenario orchestration and environment wiring.

Key file:
- `e2e/Eunomia.E2E.Harness/ScenarioRunner.cs`

Current behavior:
- reads env from `EunomiaEnvironment.FromEnvironment()`:
  - `EUNOMIA_E2E_API_BASE_URL` (default `http://localhost:8787`)
  - `EUNOMIA_E2E_CUSTOMER_TOKEN` (default `demo-customer-001`)
- runs a portfolio optimizer scenario path.

### 3) `Eunomia.E2E.AppHost`
Purpose:
- executable integration runner.

Key file:
- `e2e/Eunomia.E2E.AppHost/Program.cs`

Current behavior:
- composes `HttpClient` + `EunomiaApiClient` + `ScenarioRunner`
- prints intent/tool/reply summary
- exits non-zero on failure

### 4) `Eunomia.E2E.Tests`
Purpose:
- deterministic assertions and smoke contracts.

Key file:
- `e2e/Eunomia.E2E.Tests/E2ESmokeTests.cs`

Current behavior:
- validates health endpoint behavior
- validates portfolio contract expectations
- uses fake handler for deterministic protocol checks

### 5) `Eunomia.E2E.Mock`
Purpose:
- optional local simulator for harness-only paths.

Key file:
- `e2e/Eunomia.E2E.Mock/Program.cs`

Current behavior:
- serves fixed responses on `/`, `/health`, `/v1/chat`

## Step-by-step run guide

Run from repo root.

### Step 1) Build .NET E2E solution
Command:
`dotnet build eunomia/e2e/Eunomia.E2E.sln --configuration Release`

Expected output (short):
- Build succeeded.

### Step 2) Run .NET E2E tests
Command:
`dotnet test eunomia/e2e/Eunomia.E2E.sln --configuration Release --no-build`

Expected output (short):
- Passed! ...

### Step 3) Run AppHost against running API
Precondition:
- API is running on `http://localhost:8787`

Command:
`dotnet run --project eunomia/e2e/Eunomia.E2E.AppHost/Eunomia.E2E.AppHost.csproj`

Expected output (short):
- Running Eunomia E2E AppHost against http://localhost:8787
- Intent=portfolio; Tool=getPortfolioOptimisation; ...

### Step 4) Optional mock service
Command:
`dotnet run --project eunomia/e2e/Eunomia.E2E.Mock/Eunomia.E2E.Mock.csproj`

Expected output (short):
- Now listening on: http://localhost:5099

### Step 5) Browser E2E (Playwright)
Install once:
`pnpm --dir eunomia e2e:playwright:install`

Run:
`pnpm --dir eunomia e2e:playwright`

Expected output (short):
- 16 passed
- Includes: chat success, invalid token rejection, blocked/approval states, SSE connected + turn lifecycle events,
  human-review challenge action, network-failure messaging, and adaptive prompt-pill behavior.

## Current scope limit (explicit)

- This E2E layer is scaffolding plus core smoke contracts.
- It is not currently a full distributed production harness.
- Additional scenarios are not present in this demo:
  - deeper SSE reconnect/failure coverage,
  - secure inbound channel coverage,
  - deeper approvals lifecycle coverage,
  - rebalancing flow coverage,
  - failure-recovery coverage.

## Best practices

1) Keep black-box boundaries strict
- Validate over HTTP contracts only.
- Do not import API internals into E2E projects.

2) Keep ownership clear
- endpoint typing in BlackBox,
- scenario wiring in Harness,
- execution entrypoint in AppHost,
- assertions in Tests.

3) Keep deterministic tests first
- fast deterministic checks for CI signal,
- then add live boundary scenarios.

4) Mirror customer-visible contracts
- assert intent/tool/reply exactly as user sees them,
- include auth and error-path assertions.

5) Keep docs in lockstep
- if E2E scenario count or scope changes, update `e2e/README.md` in same slice.

## Common failure and fix

Failure:
- tests fail because API base URL or customer token is wrong.

Fix:
- set explicit env vars:
  - `export EUNOMIA_E2E_API_BASE_URL=http://localhost:8787`
  - `export EUNOMIA_E2E_CUSTOMER_TOKEN=demo-customer-001`
- rerun tests and AppHost.

## Definition of done

You can now:
- explain why Eunomia needs a separate E2E runtime,
- name each `e2e/` project and its responsibility,
- run the E2E stack end-to-end,
- extend coverage without mixing responsibilities.
