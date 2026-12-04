import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import {
  alertActionsFromEnv,
  LangfuseAlertGuard,
  verifyLangfuseSignature,
  type LangfuseAlertEvent,
} from "./alert-guard.js";

const SECRET = "whsec-test";

/** Signed the way Langfuse signs (docs, 2026-11-04): HMAC-SHA256 of "<t>.<raw body>", hex. */
function sign(body: string, secret = SECRET, t = "1793800000"): string {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

const silent = { info() {}, warn() {}, error() {} };

function event(severity: LangfuseAlertEvent["payload"]["severity"], id = `evt-${severity}`) {
  return {
    id,
    type: "monitor-alert",
    apiVersion: "v1",
    payload: {
      monitorId: "grounded-rate",
      severity,
      message: { title: "grounded share crossed alert threshold", body: "0.82 (threshold 0.95)" },
    },
  };
}

test("a Langfuse signature is checked exactly, and anything malformed fails without throwing", () => {
  const body = JSON.stringify(event("ALERT"));
  assert.equal(verifyLangfuseSignature(body, sign(body), SECRET), true);
  assert.equal(verifyLangfuseSignature(`${body} `, sign(body), SECRET), false, "body changed");
  assert.equal(verifyLangfuseSignature(body, sign(body, "other"), SECRET), false, "wrong secret");
  assert.equal(verifyLangfuseSignature(body, "garbage", SECRET), false);
  assert.equal(verifyLangfuseSignature(body, "t=1,v1=abcd", SECRET), false, "wrong length");
  assert.equal(verifyLangfuseSignature(body, "t=1,v1=zz", SECRET), false, "not hex");
});

test("offline-only: ALERT pauses live models, OK lifts it, NO_DATA keeps it, a repeat is ignored", () => {
  const lines: string[] = [];
  const log = {
    info: (_o: object, m: string) => lines.push(`info ${m}`),
    warn: (_o: object, m: string) => lines.push(`warn ${m}`),
    error: (_o: object, m: string) => lines.push(`error ${m}`),
  };
  const guard = new LangfuseAlertGuard({ actions: { "grounded-rate": "offline_only" }, log });
  assert.equal(guard.onlineBlockedBy(), null);
  assert.equal(guard.receive(event("ALERT")), true);
  assert.equal(guard.onlineBlockedBy()?.monitorId, "grounded-rate");
  assert.equal(guard.receive(event("ALERT")), false, "a retried delivery is applied once");
  guard.receive(event("NO_DATA"));
  assert.notEqual(guard.onlineBlockedBy(), null, "no data is not proof of recovery");
  guard.receive(event("OK"));
  assert.equal(guard.onlineBlockedBy(), null);
  assert.deepEqual(lines, [
    "error alert firing: live models paused, every turn answered offline",
    "warn alert update",
    "info alert eased: live models back on",
  ]);
});

test("an alert not configured as offline-only only notifies; a bad action stops start-up", () => {
  const guard = new LangfuseAlertGuard({ actions: {}, log: silent });
  guard.receive(event("ALERT"));
  assert.equal(guard.onlineBlockedBy(), null);
  assert.deepEqual(alertActionsFromEnv('{"a":"offline_only","b":"notify"}'), {
    a: "offline_only",
    b: "notify",
  });
  assert.throws(() => alertActionsFromEnv('{"a":"panic"}'), /must be "offline_only" or "notify"/);
});

test("end to end: a signed ALERT pauses the live model for chat turns; recovery brings it back", async () => {
  await withTempDir("eunomia-alerts-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      onlineComposer: async () => "You hold £157,500.00 in total.",
      alertWebhookSecret: SECRET,
      alertGuard: new LangfuseAlertGuard({
        actions: { "grounded-rate": "offline_only" },
        log: silent,
      }),
    });
    const send = (body: string, signature?: string) =>
      app.inject({
        method: "POST",
        url: "/v1/alerts/langfuse",
        headers: {
          "content-type": "application/json",
          ...(signature ? { "x-langfuse-signature": signature } : {}),
        },
        payload: body,
      });
    const turn = async () =>
      (
        await app.inject({
          method: "POST",
          url: "/v1/chat",
          headers: { authorization: "Bearer demo-customer-001" },
          payload: { message: "What is my balance?", mode: "online", model: "gpt-4o-mini" },
        })
      ).json() as { modelMode: { used: string; fallbackReason: string | null } };
    try {
      assert.equal((await turn()).modelMode.used, "online");

      const alert = JSON.stringify(event("ALERT"));
      assert.equal((await send(alert)).statusCode, 401, "unsigned");
      assert.equal((await send(alert, sign(alert, "forged"))).statusCode, 401, "forged");
      assert.equal((await turn()).modelMode.used, "online", "a refused alert changes nothing");

      assert.equal((await send(alert, sign(alert))).statusCode, 200);
      const paused = await turn();
      assert.equal(paused.modelMode.used, "offline");
      assert.equal(paused.modelMode.fallbackReason, "quality_alert");

      const ok = JSON.stringify(event("OK"));
      assert.equal((await send(ok, sign(ok))).statusCode, 200);
      assert.equal((await turn()).modelMode.used, "online");
    } finally {
      await app.close();
    }
  });
});

test("without a configured secret the webhook refuses everything", async () => {
  await withTempDir("eunomia-alerts-", async (dir) => {
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      alertWebhookSecret: "",
    });
    try {
      const body = JSON.stringify(event("ALERT"));
      const response = await app.inject({
        method: "POST",
        url: "/v1/alerts/langfuse",
        headers: { "content-type": "application/json", "x-langfuse-signature": sign(body) },
        payload: body,
      });
      assert.equal(response.statusCode, 503);
    } finally {
      await app.close();
    }
  });
});
