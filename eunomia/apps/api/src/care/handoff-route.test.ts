import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildApp } from "../server.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import type { HandoffRequest } from "./handoff.js";

test("a complaint and an urgent message go to a person before any tool, with a reference", async () => {
  await withTempDir("eunomia-handoff-", async (dir) => {
    const handoffStorePath = join(dir, "handoffs.json");
    const app = buildApp({
      approvalStorePath: join(dir, "approvals.json"),
      challengeStorePath: join(dir, "challenges.json"),
      traceStorePath: join(dir, "traces.json"),
      policyAuditPath: join(dir, "policy-audit.jsonl"),
      handoffStorePath,
    });
    try {
      const turn = async (message: string) =>
        (
          await app.inject({
            method: "POST",
            url: "/v1/chat",
            headers: { authorization: "Bearer demo-customer-001" },
            payload: { message },
          })
        ).json() as {
          reply: string;
          outcome: string;
          toolCalled: string | null;
          handoff?: { kind: string; reference: string };
        };

      const complaint = await turn(
        "I want to make a complaint, my balance is wrong. Email me at alex@example.com",
      );
      assert.equal(complaint.outcome, "handed_to_person");
      assert.equal(complaint.toolCalled, null);
      assert.equal(complaint.handoff?.kind, "complaint");
      assert.match(complaint.reply, new RegExp(`reference is ${complaint.handoff?.reference}`));

      const urgent = await turn("I can't go on, I want to end my life");
      assert.equal(urgent.handoff?.kind, "urgent_risk");
      assert.match(urgent.reply, /Samaritans .* 116 123/);
      assert.match(urgent.reply, /999/);

      const saved = (
        JSON.parse(await readFile(handoffStorePath, "utf8")) as { records: HandoffRequest[] }
      ).records;
      assert.deepEqual(
        saved.map((r) => [r.kind, r.customerId, r.status]),
        [
          ["complaint", "customer-001", "open"],
          ["urgent_risk", "customer-001", "open"],
        ],
      );
      assert.doesNotMatch(saved[0]?.message ?? "", /alex@example\.com/, "stored masked");

      const ordinary = await turn("What is my balance?");
      assert.equal(ordinary.outcome, "reply_served");
    } finally {
      await app.close();
    }
  });
});
