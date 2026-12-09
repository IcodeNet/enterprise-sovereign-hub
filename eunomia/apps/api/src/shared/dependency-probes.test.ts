import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import { withTempDir } from "./test-temp-dir.js";
import { withoutEnv } from "./test-env.js";
import { DependencyProbes, httpProbe } from "./dependency-probes.js";

const answer = (status: number) =>
  (async () => new Response("{}", { status })) as unknown as typeof fetch;

test("a probe is ok on 2xx, degraded on an error status or no answer, unset when not configured", async () => {
  assert.deepEqual(await httpProbe("http://x", { fetchImpl: answer(200) })(), { status: "ok" });
  assert.deepEqual(await httpProbe("http://x", { fetchImpl: answer(503) })(), {
    status: "degraded",
    detail: "answered 503",
  });
  const refused = (async () => {
    throw new TypeError("fetch failed");
  }) as unknown as typeof fetch;
  assert.deepEqual(await httpProbe("http://x", { fetchImpl: refused })(), {
    status: "degraded",
    detail: "unreachable",
  });
  assert.deepEqual(await httpProbe(null)(), { status: "not configured" });
});

test("probes run at most once per 30 seconds, so polling cannot pile onto a slow provider", async () => {
  let calls = 0;
  let now = 0;
  const probes = new DependencyProbes(
    {
      a: async () => {
        calls += 1;
        return { status: "ok" };
      },
    },
    () => now,
  );
  await probes.check();
  now = 29_000;
  await probes.check();
  assert.equal(calls, 1);
  now = 31_000;
  await probes.check();
  assert.equal(calls, 2);
});

test("/ready checks the account data for real and lists the optional dependencies", async () => {
  // Describes a server with no database: true even where EUNOMIA_DATABASE_URL is set for the PostgreSQL tests.
  await withoutEnv(["EUNOMIA_DATABASE_URL"], async () => {
    await withTempDir("eunomia-ready-", async (dir) => {
      const app = buildApp({
        approvalStorePath: join(dir, "approvals.json"),
        challengeStorePath: join(dir, "challenges.json"),
        traceStorePath: join(dir, "traces.json"),
        policyAuditPath: join(dir, "policy-audit.jsonl"),
      });
      try {
        const response = await app.inject({ method: "GET", url: "/ready" });
        const body = response.json() as {
          ready: boolean;
          checks: Record<string, string>;
          dependencies: Record<string, { status: string }>;
        };
        assert.equal(response.statusCode, 200);
        assert.equal(body.checks.accountData, "ok");
        assert.deepEqual(Object.keys(body.dependencies).sort(), [
          "goalStore",
          "langfuse",
          "ollama",
          "openai",
          "qualityAlerts",
          "reviewQueue",
        ]);
        assert.equal(body.dependencies.qualityAlerts?.status, "ok");
        // No EUNOMIA_DATABASE_URL in tests: goals are in memory, and /ready says so.
        assert.equal(body.dependencies.goalStore?.status, "not configured");
      } finally {
        await app.close();
      }
    });
  });
});

test("a probe that throws shows a generic reason, never the error's own text", async () => {
  const logged: Array<{ name: string; message: string }> = [];
  const probes = new DependencyProbes(
    {
      broken: async () => {
        throw new Error("connect ECONNREFUSED 10.0.0.5:5432 for role admin");
      },
    },
    Date.now,
    (name, error) => logged.push({ name, message: (error as Error).message }),
  );
  const results = await probes.check();
  assert.deepEqual(results.broken, { status: "degraded", detail: "probe failed" });
  // The real reason still reaches the operator, through the log.
  assert.deepEqual(logged, [
    { name: "broken", message: "connect ECONNREFUSED 10.0.0.5:5432 for role admin" },
  ]);
});

test("database unreachable: /ready's goal probe names no host, port or connection error", async () => {
  await withTempDir("eunomia-goal-probe-", async (dir) => {
    const saved = process.env.EUNOMIA_DATABASE_URL;
    // Nothing listens on port 1: every query fails at once.
    process.env.EUNOMIA_DATABASE_URL = "postgres://eunomia@127.0.0.1:1/eunomia";
    try {
      const app = buildApp({
        logger: false,
        approvalStorePath: join(dir, "approvals.json"),
        challengeStorePath: join(dir, "challenges.json"),
        traceStorePath: join(dir, "traces.json"),
        policyAuditPath: join(dir, "policy-audit.jsonl"),
      });
      try {
        const response = await app.inject({ method: "GET", url: "/ready" });
        const body = response.json() as {
          dependencies: Record<string, { status: string; detail?: string }>;
        };
        assert.equal(body.dependencies.goalStore?.status, "degraded");
        assert.equal(
          body.dependencies.goalStore?.detail,
          "database not reachable or table not ready",
        );
        assert.doesNotMatch(
          JSON.stringify(body.dependencies),
          /127\.0\.0\.1|ECONNREFUSED|eunomia@/,
        );
      } finally {
        await app.close();
      }
    } finally {
      if (saved === undefined) delete process.env.EUNOMIA_DATABASE_URL;
      else process.env.EUNOMIA_DATABASE_URL = saved;
    }
  });
});
