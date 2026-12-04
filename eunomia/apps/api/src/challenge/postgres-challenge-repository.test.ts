import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { CHALLENGE_REASON_OPTIONS, CHALLENGE_REQUESTED_ACTION_OPTIONS } from "./contracts.js";
import { PostgresChallengeRepository } from "./postgres-challenge-repository.js";
import { ChallengeService } from "./service.js";

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
test(
  "challenges in Postgres: one per customer, turn, reason and action, even from two servers",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const customerId = `customer-${randomUUID()}`;
    try {
      const repository = new PostgresChallengeRepository(pool);
      const request = {
        customerId,
        traceId: randomUUID(),
        reason: CHALLENGE_REASON_OPTIONS[0],
        requestedAction: CHALLENGE_REQUESTED_ACTION_OPTIONS[0],
      };
      const [a, b] = await Promise.all([
        new ChallengeService(repository).create(request),
        new ChallengeService(repository).create(request),
      ]);
      assert.equal(a.record.challengeId, b.record.challengeId);
      assert.deepEqual([a.created, b.created].sort(), [false, true]);
      const reviewed = await new ChallengeService(repository).updateStatus({
        challengeId: a.record.challengeId,
        status: "closed",
        reviewedBy: "reviewer-a",
      });
      assert.equal(reviewed?.status, "closed");
      assert.deepEqual(
        (await new ChallengeService(repository).listForUser({ customerId, role: "customer" })).map(
          (r) => r.status,
        ),
        ["closed"],
      );
    } finally {
      // Only this test's customer: the local database may hold a developer's own.
      await pool.query("delete from challenges where customer_id = $1", [customerId]);
      await pool.end();
    }
  },
);
