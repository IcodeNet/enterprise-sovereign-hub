/**
 * E08 (issue #9) acceptance: "tenant isolation verified".
 *
 * Tenant isolation means one customer (a "tenant") can neither see nor act on
 * another customer's records. Here customer 001 creates one record of every
 * kind the API keeps for a customer, and customer 002, signed in with their own
 * token, tries to reach each one. Every attempt must fail as if the record did
 * not exist, while 001 can still use their own (so a refusal is not just a
 * broken route). Runs against both storage modes: files and memory (always),
 * and PostgreSQL (only when EUNOMIA_DATABASE_URL is set, in a throwaway schema).
 *
 * Not covered here: the people list (/v1/profiles shows every test person on
 * purpose while developer tools are on, and only the signed-in one when off; see
 * routes/profiles.test.ts), and erasure ("delete my data") is a command-line tool, not an
 * API route; it is tested in privacy/erase-customer.test.ts.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { MemoryGoalStore } from "../goals/goal-store.js";
import { withHarness, type Harness } from "../writes/test-savings-platform.js";
import { withoutEnv } from "./test-env.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule"; // offline rules, no paid model

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
const OWNER = "demo-customer-001"; // sign-in token of the customer who creates the records
const OTHER = "demo-customer-002"; // sign-in token of a different customer
const REVIEWER = "demo-reviewer-001"; // sign-in token of a reviewer, who sees every customer's
/** A conversation id is made by the web app, once per conversation. */
const CONVERSATION_ID = "6f1c2a4e-1d1b-4c55-9b7e-2f5b8f1a0c22";
const GOAL = {
  purpose: "house_deposit",
  targetMinorUnits: 3_000_000, // £30,000, in pence
  targetDate: "2028-06-30",
  accessNeed: "within_3_months",
  riskProfile: "balanced",
  includeIsa: true,
  source: "stated",
};

/** Sends one request as the customer holding `token`. */
const send = (h: Harness, token: string, method: string, url: string, payload?: object) =>
  h.app.inject({
    method: method as "GET",
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload ? { payload } : {}),
  });
const json = <T>(response: { json(): unknown }) => response.json() as T;

/** Everything customer 001 creates, then everything 002 tries; used in each storage mode. */
async function checkIsolation(h: Harness): Promise<void> {
  const as = (token: string, method: string, url: string, payload?: object) =>
    send(h, token, method, url, payload);

  // --- 001 creates one record of each kind -------------------------------
  const chat = await as(OWNER, "POST", "/v1/chat", {
    message: "show my balance",
    conversationId: CONVERSATION_ID,
  });
  assert.equal(chat.statusCode, 200, chat.body);
  const { traceId } = json<{ traceId: string }>(chat);

  const challenge = await as(OWNER, "POST", "/v1/challenges", {
    traceId,
    reason: "incorrect-data",
    requestedAction: "correct",
  });
  assert.equal(challenge.statusCode, 201, challenge.body);
  const { challengeId } = json<{ challengeId: string }>(challenge);

  const approval = await as(OWNER, "POST", "/v1/approvals/request", {
    actionType: "run_projection_simulation",
  });
  assert.equal(approval.statusCode, 200, approval.body);
  const { approvalId } = json<{ approvalId: string }>(approval);

  const noticeTurn = await as(OWNER, "POST", "/v1/chat", {
    message: "Give notice on my notice account",
  });
  const { writeId } = json<{ writeRequest: { writeId: string } }>(noticeTurn).writeRequest;

  assert.equal((await as(OWNER, "PUT", "/v1/goal", GOAL)).statusCode, 200);
  assert.equal(
    (await as(OWNER, "POST", "/v1/feedback", { traceId, rating: "down", reason: "wrong_figure" }))
      .statusCode,
    200,
    "feedback on own turn is accepted",
  );

  // --- 001 can read and use every one of them ------------------------------
  const ownTrace = await as(OWNER, "GET", `/v1/traces/${traceId}`);
  // The token demo-customer-001 signs in as customer id "customer-001" (auth/demo-tokens.ts).
  assert.equal(json<{ trace: { customerId: string } }>(ownTrace).trace.customerId, "customer-001");
  assert.equal((await as(OWNER, "GET", `/v1/challenges/${challengeId}`)).statusCode, 200);
  const ownList = await as(OWNER, "GET", "/v1/challenges");
  assert.equal(json<{ items: unknown[] }>(ownList).items.length, 1);
  assert.equal((await as(OWNER, "GET", `/v1/approvals/${approvalId}`)).statusCode, 200);
  assert.equal((await as(OWNER, "GET", `/v1/writes/${writeId}`)).statusCode, 200);
  assert.equal(json<{ goal: unknown }>(await as(OWNER, "GET", "/v1/goal")).goal !== null, true);
  const mine = json<{ conversations: Array<{ turns: unknown[] }> }>(
    await as(OWNER, "GET", "/v1/dev/customer-record"),
  );
  assert.deepEqual(
    mine.conversations.map((c) => c.turns.length),
    [1],
    "001 has one conversation with one turn",
  );

  // --- 002 tries to see or act on each one ---------------------------------
  // A trace and a write read as missing (404): its existence is not theirs to learn.
  assert.equal((await as(OTHER, "GET", `/v1/traces/${traceId}`)).statusCode, 404);
  assert.equal((await as(OTHER, "GET", `/v1/writes/${writeId}`)).statusCode, 404);
  // acc-2001 is the demo notice-savings account the write request was offered for.
  const press = { accountId: "acc-2001" };
  assert.equal((await as(OTHER, "POST", `/v1/writes/${writeId}/confirm`, press)).statusCode, 404);
  // A challenge and an approval read as missing too (404 "not found", never
  // 403 "forbidden", which would confirm the id exists): the same status and
  // the same body as an id that was never made (doc 24, G7).
  for (const [kind, id] of [
    ["challenges", challengeId],
    ["approvals", approvalId],
  ] as const) {
    const theirs = await as(OTHER, "GET", `/v1/${kind}/${id}`);
    const missing = await as(OTHER, "GET", `/v1/${kind}/${randomUUID()}`);
    assert.equal(theirs.statusCode, 404, `${kind}: another customer's answers 404`);
    assert.equal(missing.statusCode, 404, `${kind}: a missing id answers 404`);
    assert.equal(theirs.body, missing.body, `${kind}: same body as a missing id`);
  }
  // A reviewer still sees every customer's (reviewing them is their job).
  for (const url of [`/v1/challenges/${challengeId}`, `/v1/approvals/${approvalId}`]) {
    assert.equal((await as(REVIEWER, "GET", url)).statusCode, 200, `reviewer reads ${url}`);
  }
  // Deciding an approval or a challenge is for reviewers only, never for a customer.
  const decision = { decision: "approved" };
  assert.equal(
    (await as(OTHER, "POST", `/v1/approvals/${approvalId}/decision`, decision)).statusCode,
    403,
  );
  const status = { status: "resolved" };
  assert.equal(
    (await as(OTHER, "PATCH", `/v1/challenges/${challengeId}/status`, status)).statusCode,
    403,
  );
  // Withdrawing "my goal" as 002 touches only 002's (empty) goal.
  await as(OTHER, "DELETE", "/v1/goal");
  // 002's own lists and goal are empty, not 001's.
  assert.deepEqual(json<{ items: unknown[] }>(await as(OTHER, "GET", "/v1/challenges")).items, []);
  assert.deepEqual(json(await as(OTHER, "GET", "/v1/goal")), { goal: null, history: [] });
  // 002 cannot vote on, or challenge, 001's answer.
  const vote = { traceId, rating: "up" };
  assert.equal((await as(OTHER, "POST", "/v1/feedback", vote)).statusCode, 404);
  const dispute = { traceId, reason: "incorrect-data", requestedAction: "correct" };
  assert.equal((await as(OTHER, "POST", "/v1/challenges", dispute)).statusCode, 404);
  // Continuing 001's conversation is refused (404) and reveals none of its turns.
  const hijack = await as(OTHER, "POST", "/v1/chat", {
    message: "what did I just ask?",
    conversationId: CONVERSATION_ID,
  });
  assert.equal(hijack.statusCode, 404);
  assert.ok(!hijack.body.includes("balance"), "none of 001's conversation is in the refusal");
  const theirs = json<{ conversations: unknown[]; goal: { current: unknown } }>(
    await as(OTHER, "GET", "/v1/dev/customer-record"),
  );
  assert.deepEqual([theirs.conversations, theirs.goal.current], [[], null]);
  // --- ...and none of that disturbed 001's records --------------------------
  const after = await as(OWNER, "GET", "/v1/dev/customer-record");
  assert.deepEqual(
    json<{ conversations: Array<{ turns: unknown[] }> }>(after).conversations.map(
      (c) => c.turns.length,
    ),
    [1],
    "002 appended nothing to 001's conversation",
  );
  assert.equal(
    json<{ goal: { targetDate: string } | null }>(await as(OWNER, "GET", "/v1/goal")).goal
      ?.targetDate,
    GOAL.targetDate,
    "002 withdrawing their goal left 001's in place",
  );
  assert.equal((await as(OWNER, "GET", `/v1/approvals/${approvalId}`)).statusCode, 200);
  assert.equal((await as(OWNER, "GET", `/v1/writes/${writeId}`)).statusCode, 200);
  assert.equal((await as(OWNER, "POST", `/v1/writes/${writeId}/confirm`, press)).statusCode, 200);
}

test("file and memory mode: one customer cannot see or act on another's records", async () => {
  await withoutEnv(["EUNOMIA_DATABASE_URL"], () =>
    withHarness(checkIsolation, { app: { goalStore: new MemoryGoalStore() } }),
  );
});

test(
  "database mode: one customer cannot see or act on another's records",
  { skip: databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)" },
  async () => {
    // A schema of its own, so the real tables are never touched.
    const schema = `isolation_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Pool({ connectionString: databaseUrl });
    const url = new URL(databaseUrl ?? "");
    url.searchParams.set("options", `-c search_path=${schema}`);
    const saved = process.env.EUNOMIA_DATABASE_URL;
    try {
      await admin.query(`create schema ${schema}`);
      process.env.EUNOMIA_DATABASE_URL = url.toString();
      // With no file paths given, every store falls back to the database.
      const noFiles = {
        approvalStorePath: undefined,
        challengeStorePath: undefined,
        traceStorePath: undefined,
        policyAuditPath: undefined,
        conversationStorePath: undefined,
        writeStorePath: undefined,
      };
      await withHarness(checkIsolation, { app: noFiles });
      // Proof the records really went to this schema's tables, not to files:
      // 001's two chat turns (the balance question and the notice request) each
      // keep a trace, and 001 set one goal.
      const kept = await admin.query<{ traces: number; goals: number }>(
        `select (select count(*)::int from ${schema}.traces) as traces,
                (select count(*)::int from ${schema}.customer_goals) as goals`,
      );
      assert.ok(kept.rows[0]!.traces >= 2 && kept.rows[0]!.goals >= 1, JSON.stringify(kept.rows));
    } finally {
      if (saved === undefined) delete process.env.EUNOMIA_DATABASE_URL;
      else process.env.EUNOMIA_DATABASE_URL = saved;
      await admin.query(`drop schema if exists ${schema} cascade`);
      await admin.end();
    }
  },
);
