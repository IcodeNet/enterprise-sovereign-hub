# E06 gateway inventory: how tools are called today

Date: 13 December 2026. Branch base: `industrialisation/eunomia` at [`75657d1`](https://github.com/IcodeNet/enterprise-sovereign-hub/commit/75657d196cc1428a5575cd72f62717b6b8903f85) ("Eunomia E01: developer view paths with EUNOMIA_CLIENTS_DIR (fixes #73) (#77)").

This is the first step of E06, the workstream for a governed tool gateway ([issue #7](https://github.com/IcodeNet/enterprise-sovereign-hub/issues/7), "Governed MCP and tool gateway"). Its scope here is routine only: write down how every tool call is made, checked, limited and recorded today, pin that behaviour with tests, and list the gaps against ordinary gateway hardening. No behaviour changes. Anything that would allow, review or block a tool based on risk scores, learned rules or weighing of evidence is out of scope and is not designed here.

Words used below:

- **Tool**: a function the assistant runs to read facts (a customer's balances, the product list, an FAQ passage) or, for a platform write, to make a change the customer confirmed.
- **Gateway**: one place every tool call passes through, which decides whether the call may run and records what happened. Today there is no single gateway: the checks below sit in several places.
- **Schema**: a description of the shape a value must have (which fields, which types). The tools use [zod](https://zod.dev), a TypeScript library that checks a value against a schema at run time.
- **Authority check**: the rule that says which tool may run for which kind of question (the "intent", e.g. `balance`, `coverage`, `faq`).
- **Platform**: the business that installs the assistant (a savings platform, a council). Its own systems can answer some tools instead of the built-in sample data.
- **Signed request**: an HTTPS POST whose body carries an HMAC signature (a keyed fingerprint made with a shared secret, so the platform can tell it came from us and was not changed).
- **Trace**: the per-turn record sent to [Langfuse](https://langfuse.com), the tracing tool the project uses, when it is configured.
- **Audit record**: the tamper-evident policy log in `apps/api/src/policy-audit/` (each record is chained to the one before, so a change is detectable).
- **MCP**: the [Model Context Protocol](https://modelcontextprotocol.io), a standard way for an AI application to call tools served by another process.

## 1. Where tools live and who calls them

There is **no MCP server or client code** in `eunomia/`. The [README](../../README.md) ("What this demo deliberately does NOT include") says the MCP layer is not built, and [plan.md](../plan.md) lists "MCP for tools and data" as a later adapter. Every tool call today is an in-process TypeScript function call, plus signed HTTPS requests to a platform's own systems.

| Kind | Where | Tools | Who calls them |
|------|-------|-------|----------------|
| Built-in tools | [`packages/tools/src/eunomia-tools.ts`](../../packages/tools/src/eunomia-tools.ts) | 8: `getAccountDetails`, `getFscsCoverage` (FSCS: the Financial Services Compensation Scheme, the UK scheme that protects savings if a bank fails), `getAvailableProducts`, `compareProducts`, `getInterestHistory`, `getAccessTimeline`, `searchFaq`, `getPortfolioOptimisation` | The agent ([`agent/eunomia-agent.ts`](../../apps/api/src/agent/eunomia-agent.ts)) after its authority check; also, directly, the readiness probe in [`server.ts`](../../apps/api/src/server.ts) (`getAvailableProducts`), the approved-plan executor in [`approval/executors.ts`](../../apps/api/src/approval/executors.ts) (`getPortfolioOptimisation`) the write cards in [`writes/kinds.ts`](../../apps/api/src/writes/kinds.ts) (`getAccessTimeline`), and the evaluation gate's preflight check in [`packages/evals/src/preflight-probe.ts`](../../packages/evals/src/preflight-probe.ts) (`getAvailableProducts`, `searchFaq`; run by `pnpm eval:gate`) |
| Platform record tools | named by the domain pack, bound in `clients/<installation>/tools.json`, read by [`domain/records.ts`](../../apps/api/src/domain/records.ts) | e.g. the councils domain's `getCouncilTaxBalance`, `getBinDay` | The chat pipeline's run-tool step ([`routes/chat-turn.ts`](../../apps/api/src/routes/chat-turn.ts)) when a message matches a bound record tool's phrases |
| Platform data reads | same `tools.json`, read by [`platform/tool-bindings.ts`](../../apps/api/src/platform/tool-bindings.ts) | savings: `listAccounts`, `listProducts`; councils: `listRecentCollections` | The built-in tools (as their data source, through `ToolContext.savings`) and the write cards |
| Platform writes | same `tools.json`; sent by [`writes/service.ts`](../../apps/api/src/writes/service.ts) | e.g. giving notice on a savings account, reporting a missed bin | Only after the customer presses Confirm on a card; a model never takes part |
| Development tool servers | [`dev/records-server.ts`](../../apps/api/src/dev/records-server.ts), [`dev/savings-platform.ts`](../../apps/api/src/dev/savings-platform.ts), [`dev/council-platform.ts`](../../apps/api/src/dev/council-platform.ts) | fictional platforms for local development and tests | Reached through `EUNOMIA_TOOLS_LOCAL_HOSTS` (loopback only, refused when `NODE_ENV=production`) |

A language model never names a tool. The intent is classified (rules, or a model when configured), and code picks the tool for that intent. So "an unknown tool name" can come only from code or from `tools.json`, not from a chat message.

## 2. What happens to one call, step by step

| Concern | Built-in tools | Platform reads, record tools and writes |
|---------|----------------|------------------------------------------|
| **Authorised** | In the agent, before each call: `evaluateToolAuthority(intent, tool)` in [`agent/tool-authority-policy.ts`](../../apps/api/src/agent/tool-authority-policy.ts) (an owner-review area, read only here). A tool not in the registry, or not allowed for the intent, is refused with a "Policy decision: Denied" result. The tool itself does not check: direct callers (table above) skip it. | `tools.json` is checked once per process: version 1, a secret name in capitals, hosts that are names (no addresses), every URL HTTPS on a listed host, and every tool one the domain names. One mistake binds nothing (fail closed). A record tool runs only for the intent `record`; a write only after a card is confirmed. |
| **Who the call is for** | `ToolContext.customerId`, taken from the sign-in, never from the message. | The signed body's `customer_id`, from the sign-in. |
| **Input checked** | Yes, by zod, before running. Unknown fields are **dropped silently**, not refused (pinned). | The body is built by our code (tool name, customer id, write fields); nothing from the message goes in. |
| **Output checked** | Yes, by zod, after running; a failure is `ToolContractError` (output). | Record tools: against the fields the domain pack names (others dropped). Savings data reads: `platformSavingsData` in [`mock-store.ts`](../../packages/tools/src/mock-store.ts). Writes: by the write's own reply check. |
| **Timed out** | **No limit of the tool's own** (pinned). | [`platform/outbound.ts`](../../apps/api/src/platform/outbound.ts): 2 s to connect, 5 s in all, 256 KB at most, JSON only, no redirects. Record tools also get the turn's 20-second deadline; the savings data reads **do not** (the turn runner in [`routes/turn-runner.ts`](../../apps/api/src/routes/turn-runner.ts) does not pass the turn's signal), so they rely on the 5-second limit. |
| **Retried** | Not by the tool (pinned). The run-tool step retries the whole read **once** after 150 ms, except for a `ToolContractError` (it would fail the same way). | Not by the gateway (pinned: one request). Same single retry in run-tool for reads. Writes are never retried by us; pressing Confirm again resends the same idempotency key (an id that lets the platform make the change only once). |
| **Rate limited** | Per customer per turn only: 30 turns a minute by default (`EUNOMIA_RATE_LIMIT_PER_MINUTE`, [`shared/rate-limit.ts`](../../apps/api/src/shared/rate-limit.ts)). **No per-tool limit.** | Same. A circuit breaker per tool ([`shared/circuit-breaker.ts`](../../apps/api/src/shared/circuit-breaker.ts)) stops calls for 30 s after 3 failed turns in a row (`EUNOMIA_BREAKER_FAILURE_THRESHOLD`, `EUNOMIA_BREAKER_RESET_MS`). |
| **Traced** | Every call through `defineTool` goes to the process-wide `ToolCallObserver`; with Langfuse on, [`trace/langfuse-telemetry.ts`](../../apps/api/src/trace/langfuse-telemetry.ts) records a `tool:<name>` span with the input as sent, the checked output, or the error. Only inside a turn: a direct call outside one (readiness, approved plan) is not traced. | Record tools: the same span (`aroundToolCall`). Platform data reads and writes: **no span of their own**; a data read shows up only inside the built-in tool's span that needed it. |
| **Audited** | One policy-audit record **per turn** (intent, decision, outcome), not per tool call; the per-turn trace record names the tool. | Writes keep their own record (offered, sending, done, refused, unconfirmed) in the write store. |
| **On error** | `ToolContractError` names the tool, the side (input or output) and the field paths with zod codes, **never the values** (pinned). Input errors become the turn error `internal`, output errors `tool_invalid_output`; other errors `tool_unavailable` after the retry. The customer gets a fixed reply from the error catalogue. | `OutboundError` with a reason (`blocked_address`, `not_allowed`, `timeout`, `status`, `redirect`, `too_large`, `not_json`, `network`) and a short message; never the body, never the secret (pinned for an error status whose reply echoes the secret). |

## 3. Tools that reach outside the process

Only the platform bindings make network calls. Configuration:

- **Endpoints**: `clients/<installation>/tools.json` lists `hosts` and one `url` per tool (HTTPS only, no user, password or fragment, host must be listed). See [`docs/platform-tools.md`](../platform-tools.md).
- **Credential**: one signing secret per installation. `tools.json` holds only its **name** (e.g. `TEST_COUNCIL_TOOLS_KEY`); the value comes from the environment and must be at least 32 characters. It is read inside the binding at call time and used only to sign; it is never sent, logged, traced or shown in the installation panel.
- **Egress** (outgoing traffic) protection: every address a host name resolves to is checked against blocked ranges (private, loopback, link-local including the cloud metadata address 169.254.169.254, and others); the socket connects to the checked address; certificates are always checked. This guards against server-side request forgery (SSRF: tricking our server into calling something on our own network).
- **Development**: `EUNOMIA_TOOLS_LOCAL_HOSTS` maps a listed host to a loopback port over plain HTTP; it is refused in production.

The built-in tools read the sample data in `packages/tools` or the platform's data reads; the FAQ search reads the built-in passages or the installation's own corpus, all in process.

## 4. Gaps against routine gateway hardening

| Hardening point | Today | Gap |
|-----------------|-------|-----|
| Deny unknown tools | The authority registry refuses names it does not know; `tools.json` refuses tools the domain does not name; the two registries match exactly (pinned). | The check sits in the agent, not at the tool: any code that imports a tool can run it unchecked (pinned). Four paths do so today: the readiness probe, the approved-plan executor, the write cards and the evaluation gate's preflight check. The tool registry object is not frozen at run time (pinned). |
| Schema validation both ways | Input and output checked at run time for built-in tools; output checked for record tools and data reads. | Unknown input fields are dropped, not refused (pinned). Writes' and data reads' request bodies have no schema of their own (built by code, so low risk). |
| Timeouts | Platform calls: 2 s connect, 5 s total; turn deadline 20 s. | No per-tool limit inside the tool (pinned). Savings data reads ignore the turn deadline. |
| Per-tool limits | Per-customer turn limit; per-tool circuit breaker. | No fixed per-tool call limit (e.g. calls per customer per minute for one tool). |
| Audit of every call | Per-turn audit record; per-call trace span inside a turn when Langfuse is on. | No audit record per tool call. Calls outside a turn and platform data reads and writes have no span of their own. Without Langfuse, there is no per-call record at all. |
| Secrets never in logs | Secret value never passed to tools, never in errors (pinned); contract errors carry paths, not values (pinned). | The trace mask covers personal-data field names and `token`, `password`, `authorization`, but not `secret`, `apiKey` or a signature field (pinned). No log redaction setting on the API's logger. |
| MCP | None. | The issue's MCP gateway does not exist yet; the hardening below should land first, so an MCP adapter can sit behind the same gate. |

## 5. Proposed next small PRs

Each is routine and changes one thing; each flips the matching "GAP" test from pinning the gap to pinning the fix.

1. **One call path with the existing check.** A `callTool(name, input, ctx, intent)` in the API that looks the tool up in a frozen registry, refuses an unknown name, runs the existing `evaluateToolAuthority` unchanged, then the tool. The four direct callers move to it, each with a named, documented purpose: the readiness probe, the approved-plan executor, the write cards and the evaluation gate's preflight check. It calls the authority policy without editing it, but it moves where that policy is applied, so the owner reviews the PR before it starts ([doc 13](13-e01-extraction-plan.md#areas-that-need-an-owner-review-first) lists the policy files as owner-review areas). Moving the preflight check needs the same review: it is one of the `packages/evals` gate files doc 13 lists there.
2. **Strict input schemas.** Built-in tool inputs refuse unknown fields (zod's strict objects), so a call with an unexpected field fails as `ToolContractError` (input).
3. **Time limits per tool, and the turn deadline everywhere.** A fixed time limit per tool in `defineTool` (a setting, not a learned value), and the turn's signal passed to the savings data reads in the turn runner.
4. **Credentials masked in traces and logs.** Add credential-like field names (`secret`, `apiKey`, `key`, signature headers) to the trace mask, and a redaction list for the API's logger.
5. **A record of every tool call.** One line per call (tool, source, customer reference, outcome, duration, error paths, never values) written whether or not Langfuse is on, including calls outside a turn and platform data reads and writes. Where it is stored needs an owner decision, because `policy-audit/` is an owner-review area. Fixed per-tool call limits follow in a later PR.

## 6. Tests added (behaviour pinned, nothing changed)

- [`packages/tools/src/gateway-inventory.test.ts`](../../packages/tools/src/gateway-inventory.test.ts) (7 tests): the eight-tool registry and that it is not frozen; unknown input fields dropped (GAP, PR 2); input and output errors carry paths and codes, never values; the observer sees every call with its input as sent, refused ones included; no time limit of a tool's own (GAP, PR 3); a failing data source passes its error through, read once.
- [`apps/api/src/platform/gateway-inventory.test.ts`](../../apps/api/src/platform/gateway-inventory.test.ts) (6 tests): tool registry and authority registry match; an unknown tool is refused; a direct call skips the authority check (GAP, PR 1); `tools.json` comment keys and unknown tools; a failing platform read is sent once and its error carries neither the secret nor the platform's reply; the trace mask's credential gap (GAP, PR 4).

Mutation check (each source file copied aside, changed, the test run, the copy restored): skipping the comment-key rule in `tool-bindings.ts`, putting the secret into the error-status message in `outbound.ts`, and handing the observer an empty input in `eunomia-tools.ts` each made the matching test fail.
