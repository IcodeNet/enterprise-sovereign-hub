/**
 * E03 (issue #34): one partner's platform key must not reach another
 * partner's conversations. A platform key is the secret a partner's server
 * uses on the public API (/public/v1); a "partner" is one organisation that
 * has its own keys. Conversation ids are chosen by the partner and the routes
 * take only that id, so without a check any key could name another partner's
 * conversation.
 *
 * Partner A starts a conversation and sends one message. Partner B, with its
 * own key, then tries every route that addresses it by id: read, hand over,
 * finish and send a message. Each must answer 404 ("no such conversation", the
 * same as for an id that was never used, so B learns nothing), change nothing,
 * and leave A able to carry on. A second key of the same partner (as during a
 * key rotation) must still reach it.
 *
 * Issue #49: customer ids are the platforms' own and could be shared, so a
 * partner may only name customers it has been allowed to act for (granted
 * with `platform-key grant-customer`). B, allowed only its own customer, tries
 * to start a conversation naming A's customer, to look up and confirm A's
 * customer's writes: each is refused with the same 404 as for a customer id
 * nobody has. Revoking A's grant stops A's existing conversation too.
 *
 * Issue #47: a customer may be granted to two partners, so a write card
 * belongs to the partner whose conversation showed it: the other partner's
 * lookup or press answers the same 404 as a write id never used, and a card
 * from the customer's own web chat is reached by no partner.
 *
 * Runs on memory always (partner conversations have no file store), and on
 * PostgreSQL only when EUNOMIA_DATABASE_URL is set, in a throwaway schema.
 *
 * Offline: the rule-based classifier answers, no paid model is called.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer, connect, type Server, type Socket } from "node:net";
import { promisify } from "node:util";
import pg from "pg";
import { MemoryPublicConversationStore } from "../platform/conversations.js";
import {
  byIdBytes,
  customerListLines,
  MemoryCustomerGrantStore,
  quoteCustomerId,
  type CustomerGrantStore,
} from "../platform/customer-grants.js";
import {
  LEGACY_PARTNER_ID,
  MemoryPlatformKeyStore,
  newPlatformKey,
  parsePartnerId,
  rotateKey,
  type PlatformKeyStore,
} from "../platform/keys.js";
import { PostgresPlatformKeyStore } from "../platform/postgres-keys.js";
import { PostgresPublicConversationStore } from "../platform/postgres-conversations.js";
import { PostgresCustomerGrantStore } from "../platform/postgres-customer-grants.js";
import { PostgresConversationStore } from "../conversation/postgres-conversation-store.js";
import { withHarness } from "../writes/test-savings-platform.js";
import { PostgresWriteRepository } from "../writes/postgres-write-repository.js";
import { withoutEnv } from "./test-env.js";
import { withTempDir } from "./test-temp-dir.js";
import { withoutTraceId } from "../platform/test-error-body.js";

process.env.EUNOMIA_PRIMARY_CLASSIFIER = "rule"; // offline rules, no paid model
process.env.EUNOMIA_INSTALLATION = "brookfield";
const { buildApp } = await import("../server.js");

const databaseUrl = process.env.EUNOMIA_DATABASE_URL;
const PARTNER_A = "partner-a";
const PARTNER_B = "partner-b";
/** The id partner A gives its conversation; partner B names the very same id. */
const CONVERSATION = "shared-looking-id-1";
/** A customer of partner A (a Brookfield resident in the sample data). */
const CUSTOMER_A = "customer-001";
/** Partner B's own customer, the only one B has been allowed to act for. */
const CUSTOMER_B = "customer-002";
const QUESTION = "When is my bin collected?";

interface Stores {
  keys: PlatformKeyStore;
  publicConversations: MemoryPublicConversationStore | PostgresPublicConversationStore;
  customerGrants: CustomerGrantStore;
}

async function checkPartnerIsolation(stores: Stores, appOptions: object): Promise<void> {
  const now = new Date().toISOString();
  const a = newPlatformKey({ name: "a", scope: "runtime", now, partnerId: PARTNER_A });
  const a2 = newPlatformKey({ name: "a-new", scope: "runtime", now, partnerId: PARTNER_A });
  const b = newPlatformKey({ name: "b", scope: "runtime", now, partnerId: PARTNER_B });
  for (const made of [a, a2, b]) await stores.keys.insert(made.key);
  await stores.customerGrants.grant(PARTNER_A, CUSTOMER_A, now);
  await stores.customerGrants.grant(PARTNER_B, CUSTOMER_B, now);
  const app = buildApp({ logger: false, publicApi: stores, ...appOptions });
  const as = (secret: string, method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
    app.inject({
      method,
      url: `/public/v1${url}`,
      headers: { authorization: `Bearer ${secret}` },
      ...(payload ? { payload } : {}),
    });
  try {
    // --- A creates a conversation and has one answered turn ---------------
    const started = await as(a.secret, "POST", "/conversations", {
      id: CONVERSATION,
      customer_id: CUSTOMER_A,
      channel: "web",
    });
    assert.equal(started.statusCode, 201, started.body);
    const sent = await as(a.secret, "POST", `/conversations/${CONVERSATION}/messages`, {
      id: "m-1",
      body: QUESTION,
    });
    assert.equal(sent.statusCode, 200, sent.body);

    // --- B tries every route that takes the conversation id ----------------
    const asB = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
      as(b.secret, method, url, payload);
    const attempts = [
      await asB("GET", `/conversations/${CONVERSATION}`),
      await asB("PUT", `/conversations/${CONVERSATION}/assignee`, {
        assignee_type: "person",
        assignee_id: "agent-smith",
      }),
      await asB("PUT", `/conversations/${CONVERSATION}/finish`),
      await asB("POST", `/conversations/${CONVERSATION}/messages`, {
        id: "m-b",
        body: "What did the last person ask?",
      }),
    ];
    for (const response of attempts) {
      assert.equal(response.statusCode, 404, response.body);
      assert.ok(!response.body.includes(CUSTOMER_A), "A's customer id is not in the refusal");
      assert.ok(!response.body.includes("collect"), "none of A's turns is in the refusal");
    }
    // The refusal is the same as for an id nobody used (B cannot tell the two apart).
    const unused = await asB("GET", "/conversations/never-used");
    assert.deepEqual(withoutTraceId(attempts[0]!), withoutTraceId(unused));
    // Issue #49: B starts a conversation of its own but names A's customer. It must be
    // refused, or every turn would run as A's customer (goal, records, write cards).
    const impostor = await asB("POST", "/conversations", {
      id: "b-own-id",
      customer_id: CUSTOMER_A,
      channel: "web",
    });
    assert.equal(impostor.statusCode, 404, impostor.body);
    // The same refusal as for a customer id nobody has: B cannot tell A's customer exists.
    const nobody = await asB("POST", "/conversations", {
      id: "b-other-id",
      customer_id: "customer-nobody-has",
      channel: "web",
    });
    assert.deepEqual(withoutTraceId(impostor), withoutTraceId(nobody));
    assert.equal(impostor.json().code, "not_found");
    assert.ok(!impostor.body.includes(CUSTOMER_A), "the refusal does not echo the customer id");
    // A NUL character in a customer id is refused as invalid, on every route that takes one.
    const nul = "customer\u0000-001";
    for (const response of [
      await asB("POST", "/conversations", { id: "b-nul", customer_id: nul, channel: "web" }),
      await asB("GET", `/writes/${randomUUID()}?customer_id=customer%00-001`),
      await asB("POST", `/writes/${randomUUID()}/confirm`, { customer_id: nul, account_id: "a" }),
    ]) {
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(response.json().code, "invalid_argument");
    }
    // Nothing was made: the id stays free (B reads it as missing) and B can use it for its own.
    assert.equal((await asB("GET", "/conversations/b-own-id")).statusCode, 404);
    const ownCustomer = { id: "b-own-id", customer_id: CUSTOMER_B, channel: "web" };
    assert.equal((await asB("POST", "/conversations", ownCustomer)).statusCode, 201);
    // A's customer's writes: looking one up or pressing Confirm reads as missing too,
    // exactly as for a write id that does not exist.
    const writeId = randomUUID();
    const lookups = [
      await asB("GET", `/writes/${writeId}?customer_id=${CUSTOMER_A}`),
      await asB("POST", `/writes/${writeId}/confirm`, {
        customer_id: CUSTOMER_A,
        account_id: "acc-1",
      }),
    ];
    const unknownWrite = await asB("GET", `/writes/${writeId}?customer_id=${CUSTOMER_B}`);
    for (const response of lookups) {
      assert.equal(response.statusCode, 404, response.body);
      assert.deepEqual(withoutTraceId(response), withoutTraceId(unknownWrite));
    }
    // Starting a conversation under A's id must not return or take over A's record:
    // with A's customer it is refused as above; with B's own, the id is taken (409).
    const takeover = await asB("POST", "/conversations", {
      id: CONVERSATION,
      customer_id: CUSTOMER_A,
      channel: "web",
    });
    assert.equal(takeover.statusCode, 404, takeover.body);
    const sameId = await asB("POST", "/conversations", {
      id: CONVERSATION,
      customer_id: CUSTOMER_B,
      channel: "web",
    });
    assert.equal(sameId.statusCode, 409, sameId.body);
    assert.ok(!sameId.body.includes("brookfield"), sameId.body);
    assert.ok(!sameId.body.includes(CUSTOMER_A), sameId.body);

    // --- ...none of it disturbed A: same state, same single turn ----------
    for (const secret of [a.secret, a2.secret]) {
      const mine = await as(secret, "GET", `/conversations/${CONVERSATION}`);
      assert.equal(mine.statusCode, 200, mine.body);
      const body = mine.json() as {
        status: string;
        assignee_type: string;
        customer_id: string;
        turns: unknown[];
      };
      assert.deepEqual(
        [body.status, body.assignee_type, body.customer_id, body.turns.length],
        ["open", "agent", CUSTOMER_A, 1],
      );
    }
    // Revoking A's grant for its customer stops A's existing conversation too (it reads
    // as missing, like any other), and granting it again restores it.
    assert.equal(await stores.customerGrants.revoke(PARTNER_A, CUSTOMER_A), true);
    assert.equal((await as(a.secret, "GET", `/conversations/${CONVERSATION}`)).statusCode, 404);
    const afterRevoke = await as(a.secret, "POST", `/conversations/${CONVERSATION}/messages`, {
      id: "m-revoked",
      body: QUESTION,
    });
    assert.equal(afterRevoke.statusCode, 404, afterRevoke.body);
    assert.deepEqual(withoutTraceId(afterRevoke), withoutTraceId(unused));
    const restart = await as(a.secret, "POST", "/conversations", {
      id: "a-new-id",
      customer_id: CUSTOMER_A,
      channel: "web",
    });
    assert.equal(restart.statusCode, 404, restart.body);
    await stores.customerGrants.grant(PARTNER_A, CUSTOMER_A, now);
    // A (through its other key) can still use every route.
    const next = await as(a2.secret, "POST", `/conversations/${CONVERSATION}/messages`, {
      id: "m-2",
      body: QUESTION,
    });
    assert.equal(next.statusCode, 200, next.body);
    assert.equal(
      (
        await as(a.secret, "PUT", `/conversations/${CONVERSATION}/assignee`, {
          assignee_type: "person",
          assignee_id: "agent-jones",
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (await as(a.secret, "PUT", `/conversations/${CONVERSATION}/finish`)).statusCode,
      200,
    );
  } finally {
    await app.close();
  }
}

test("file and memory mode: one partner's key cannot reach another partner's conversation", async () => {
  await withoutEnv(["EUNOMIA_DATABASE_URL"], () =>
    withTempDir("eunomia-partner-keys-", async (dir) => {
      await checkPartnerIsolation(
        {
          keys: new MemoryPlatformKeyStore(),
          publicConversations: new MemoryPublicConversationStore(),
          customerGrants: new MemoryCustomerGrantStore(),
        },
        {
          approvalStorePath: join(dir, "approvals.json"),
          challengeStorePath: join(dir, "challenges.json"),
          traceStorePath: join(dir, "traces.json"),
          policyAuditPath: join(dir, "policy-audit.jsonl"),
          conversationStorePath: join(dir, "conversations.json"),
        },
      );
    }),
  );
});

test("rotating a key keeps its partner and its access, and never reaches legacy data", async () => {
  await withoutEnv(["EUNOMIA_DATABASE_URL"], () =>
    withTempDir("eunomia-partner-rotate-", async (dir) => {
      const keys = new MemoryPlatformKeyStore();
      const publicConversations = new MemoryPublicConversationStore();
      const now = new Date();
      const old = newPlatformKey({
        name: "a",
        scope: "runtime",
        now: now.toISOString(),
        partnerId: PARTNER_A,
      });
      await keys.insert(old.key);
      const rotated = await rotateKey(keys, old.key.keyId, { now, overlapHours: 24 });
      assert.ok(rotated);
      assert.equal(rotated.key.partnerId, PARTNER_A, "the new key acts for the same partner");
      // A conversation that predates partners: the "legacy" partner's.
      const at = now.toISOString();
      await publicConversations.create({
        id: "legacy-1",
        conversationId: randomUUID(),
        partnerId: LEGACY_PARTNER_ID,
        customerId: CUSTOMER_A,
        channel: "web",
        status: "open",
        assigneeType: "agent",
        assigneeId: null,
        metadata: null,
        createdAt: at,
        updatedAt: at,
      });
      const app = buildApp({
        logger: false,
        publicApi: {
          keys,
          publicConversations,
          customerGrants: new MemoryCustomerGrantStore({ [PARTNER_A]: [CUSTOMER_A] }),
        },
        approvalStorePath: join(dir, "approvals.json"),
        challengeStorePath: join(dir, "challenges.json"),
        traceStorePath: join(dir, "traces.json"),
        policyAuditPath: join(dir, "policy-audit.jsonl"),
        conversationStorePath: join(dir, "conversations.json"),
      });
      const get = (secret: string, id: string) =>
        app.inject({
          method: "GET",
          url: `/public/v1/conversations/${id}`,
          headers: { authorization: `Bearer ${secret}` },
        });
      try {
        const made = await app.inject({
          method: "POST",
          url: "/public/v1/conversations",
          headers: { authorization: `Bearer ${old.secret}` },
          payload: { id: "a-1", customer_id: CUSTOMER_A, channel: "web" },
        });
        assert.equal(made.statusCode, 201, made.body);
        // Both the old key (during the overlap) and the new one reach A's conversation...
        assert.equal((await get(old.secret, "a-1")).statusCode, 200);
        assert.equal((await get(rotated.secret, "a-1")).statusCode, 200);
        // ...and neither reaches the legacy partner's.
        assert.equal((await get(old.secret, "legacy-1")).statusCode, 404);
        assert.equal((await get(rotated.secret, "legacy-1")).statusCode, 404);
      } finally {
        await app.close();
      }
    }),
  );
});

/** What every customer grant store must do (issue #49): deny by default, per partner. */
async function checkGrantStore(grants: CustomerGrantStore) {
  const at = new Date().toISOString();
  assert.equal(await grants.allows(PARTNER_A, CUSTOMER_A), false, "denied until granted");
  assert.equal(await grants.grant(PARTNER_A, CUSTOMER_A, at), true);
  assert.equal(await grants.grant(PARTNER_A, CUSTOMER_A, at), false, "a repeat changes nothing");
  assert.equal(await grants.allows(PARTNER_A, CUSTOMER_A), true);
  assert.equal(await grants.allows(PARTNER_B, CUSTOMER_A), false, "another partner is not");
  assert.equal(await grants.allows(PARTNER_A, CUSTOMER_A.toUpperCase()), false, "exact ids");
  await grants.grant(PARTNER_A, CUSTOMER_B, at);
  assert.deepEqual(
    (await grants.list(PARTNER_A)).map((grant) => grant.customerId),
    [CUSTOMER_A, CUSTOMER_B],
  );
  assert.deepEqual(await grants.list(PARTNER_B), []);
  // Byte order of the id, the same in every store whatever the database's language.
  for (const id of ["b", "B", "a-2", "a10", "\u00e9", "Z"]) await grants.grant(PARTNER_B, id, at);
  assert.deepEqual(
    (await grants.list(PARTNER_B)).map((grant) => grant.customerId),
    ["B", "Z", "a-2", "a10", "b", "\u00e9"],
  );
  assert.deepEqual(await grants.partnersOf(CUSTOMER_B), [PARTNER_A]);
  // Every partner with a grant, each once, in byte order (the reviewers' partner list,
  // doc 23 item 4). The shared test database may hold other tests' partners too.
  const partners = await grants.partners();
  assert.ok(partners.includes(PARTNER_A) && partners.includes(PARTNER_B), "both partners listed");
  assert.equal(new Set(partners).size, partners.length, "each partner once");
  assert.deepEqual(partners, [...partners].sort(byIdBytes), "in byte order");
  assert.equal(await grants.revoke(PARTNER_A, CUSTOMER_A), true);
  assert.equal(await grants.revoke(PARTNER_A, CUSTOMER_A), false);
  assert.equal(await grants.allows(PARTNER_A, CUSTOMER_A), false);
}

test("memory: customer grants deny by default and are per partner", async () => {
  await checkGrantStore(new MemoryCustomerGrantStore());
});

/**
 * Issue #61: what `platform-key list-customers` prints. Ids are quoted so
 * spaces at their ends show, and a customer granted to other partners too
 * (allowed since #47) names them, so an operator reviewing a partner's list
 * after the upgrade sees what is shared.
 */
async function checkCustomerList(grants: CustomerGrantStore) {
  const at = "2026-12-13T10:00:00.000Z";
  assert.deepEqual(await customerListLines(grants, PARTNER_A), [
    `0 customer(s) for partner ${PARTNER_A}.`,
  ]);
  await grants.grant(PARTNER_A, CUSTOMER_A, at);
  await grants.grant(PARTNER_A, " x ", at);
  await grants.grant(PARTNER_B, CUSTOMER_A, at);
  await grants.grant("partner-c", CUSTOMER_A, at);
  await grants.grant(PARTNER_B, " x", at);
  assert.deepEqual(await customerListLines(grants, PARTNER_A), [
    `" x "  granted ${at}`,
    `"${CUSTOMER_A}"  granted ${at}  also granted to: ${PARTNER_B}, partner-c`,
    `2 customer(s) for partner ${PARTNER_A}; 1 also granted to other partners.`,
  ]);
}

test("memory: list-customers quotes ids and marks customers other partners have too", async () => {
  await checkCustomerList(new MemoryCustomerGrantStore());
});

/**
 * Issue #67: an id with an invisible or look-alike character must not print
 * like a different id. Everything outside printable ASCII is a \uXXXX escape,
 * accented letters included, and the printed id is still JSON for the same id.
 */
test("quoted customer ids escape every character outside printable ASCII", () => {
  const cases: [string, string][] = [
    ["customer-001", '"customer-001"'],
    [" x ", '" x "'],
    ["a\u00a0b", '"a\\u00a0b"'], // non-breaking space
    ["a\u200bb", '"a\\u200bb"'], // zero-width space
    ["a\u202eb", '"a\\u202eb"'], // right-to-left override
    ["caf\u00e9", '"caf\\u00e9"'], // precomposed accented letter
    ["cafe\u0301", '"cafe\\u0301"'], // the same letter, with a combining accent
    ["x\u007f", '"x\\u007f"'], // DEL, a control character JSON leaves as is
    ["\u{1f600}", '"\\ud83d\\ude00"'], // beyond U+FFFF: its two UTF-16 halves
    ['q"\\\n', '"q\\"\\\\\\n"'], // JSON's own escapes are kept
  ];
  for (const [id, printed] of cases) {
    assert.equal(quoteCustomerId(id), printed, JSON.stringify(id));
    assert.match(printed, /^[\x20-\x7e]*$/, "only printable ASCII is printed");
    assert.equal(JSON.parse(printed), id, "the printed id reads back to the id");
  }
});

test("partner ids: tidied, checked, and 'legacy' only on purpose", () => {
  assert.deepEqual(parsePartnerId("  Brookfield-Council "), {
    ok: true,
    partnerId: "brookfield-council",
  });
  for (const bad of ["", "   ", "a b", "a_b", "x".repeat(65), "caf\u00e9"]) {
    assert.equal(parsePartnerId(bad).ok, false, JSON.stringify(bad));
  }
  assert.equal(parsePartnerId("legacy").ok, false);
  assert.deepEqual(parsePartnerId("LEGACY", { allowLegacy: true }), {
    ok: true,
    partnerId: "legacy",
  });
});

/** A conversation row as the store keeps it, for seeding the database directly. */
const conversationRow = (id: string, partnerId: string, customerId: string) => {
  const at = new Date().toISOString();
  return {
    id,
    conversationId: randomUUID(),
    partnerId,
    customerId,
    channel: "web",
    status: "open" as const,
    assigneeType: "agent" as const,
    assigneeId: null,
    metadata: null,
    createdAt: at,
    updatedAt: at,
  };
};

/** A schema of its own, so the real tables are never touched. */
async function withSchema(run: (pool: pg.Pool, url: string) => Promise<void>): Promise<void> {
  const schema = `partner_keys_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const url = new URL(databaseUrl ?? "");
  url.searchParams.set("options", `-c search_path=${schema}`);
  const pool = new pg.Pool({ connectionString: url.toString() });
  const saved = process.env.EUNOMIA_DATABASE_URL;
  try {
    await admin.query(`create schema ${schema}`);
    process.env.EUNOMIA_DATABASE_URL = url.toString();
    await run(pool, url.toString());
  } finally {
    if (saved === undefined) delete process.env.EUNOMIA_DATABASE_URL;
    else process.env.EUNOMIA_DATABASE_URL = saved;
    await pool.end();
    await admin.query(`drop schema if exists ${schema} cascade`);
    await admin.end();
  }
}

const skip = databaseUrl ? false : "EUNOMIA_DATABASE_URL not set (pnpm db:up, then set it)";
const noFiles = {
  approvalStorePath: undefined,
  challengeStorePath: undefined,
  traceStorePath: undefined,
  policyAuditPath: undefined,
  conversationStorePath: undefined,
  writeStorePath: undefined,
};

test(
  "database mode: one partner's key cannot reach another partner's conversation",
  { skip },
  async () => {
    await withSchema(async (pool) => {
      await checkPartnerIsolation(
        {
          keys: new PostgresPlatformKeyStore(pool),
          publicConversations: new PostgresPublicConversationStore(pool),
          customerGrants: new PostgresCustomerGrantStore(pool),
        },
        noFiles,
      );
    });
  },
);

test("database mode: customer grants deny by default and are per partner", { skip }, async () => {
  await withSchema(async (pool) => {
    await checkGrantStore(new PostgresCustomerGrantStore(pool));
  });
});

test(
  "database mode: list-customers quotes ids and marks customers other partners have too",
  { skip },
  async () => {
    await withSchema(async (pool) => {
      await checkCustomerList(new PostgresCustomerGrantStore(pool));
    });
  },
);

test(
  "database mode: grant-customer, list-customers and revoke-customer work from the key tool",
  { skip, timeout: 60_000 },
  async () => {
    await withSchema(async (pool, url) => {
      const run = (...args: string[]) =>
        promisify(execFile)(
          process.execPath,
          [
            "--import",
            "tsx",
            fileURLToPath(new URL("../scripts/platform-key.ts", import.meta.url)),
            ...args,
          ],
          { env: { ...process.env, EUNOMIA_DATABASE_URL: url }, timeout: 15_000 },
        ).then(
          (done) => ({ code: 0, out: done.stdout + done.stderr }),
          (error: { code?: number; stdout?: string; stderr?: string }) => ({
            code: error.code ?? 1,
            out: `${error.stdout ?? ""}${error.stderr ?? ""}`,
          }),
        );
      const grants = new PostgresCustomerGrantStore(pool);
      const granted = await run(
        "grant-customer",
        "--partner",
        "Partner-A",
        "--customer=customer-001",
      );
      assert.equal(granted.code, 0, granted.out);
      assert.equal(await grants.allows(PARTNER_A, CUSTOMER_A), true);
      const listed = await run("list-customers", "--partner=partner-a");
      assert.match(
        listed.out,
        /^"customer-001" {2}granted \S+\n1 customer\(s\) for partner partner-a\.$/m,
      );
      assert.match(granted.out, /may now act for customer "customer-001"\./);
      // --partner and --customer are both required.
      assert.equal((await run("grant-customer", "--customer=customer-001")).code, 2);
      assert.equal((await run("grant-customer", "--partner=partner-a")).code, 2);
      assert.equal((await run("list-customers")).code, 2);
      const revoked = await run(
        "revoke-customer",
        "--partner=partner-a",
        "--customer=customer-001",
      );
      assert.equal(revoked.code, 0, revoked.out);
      assert.match(revoked.out, /can no longer name customer "customer-001",/);
      assert.equal(await grants.allows(PARTNER_A, CUSTOMER_A), false);
      const again = await run("revoke-customer", "--partner=partner-a", "--customer=customer-001");
      assert.equal(again.code, 2, "revoking a grant that is not there says so");
      assert.match(again.out, /no grant for customer "customer-001";/);
      // The id is used exactly as given, as the API compares it: never trimmed.
      const spaced = await run("grant-customer", "--partner=partner-a", "--customer= x ");
      assert.equal(spaced.code, 0, spaced.out);
      // Quoted, so the spaces at its ends show (issue #61).
      assert.match(spaced.out, /may now act for customer " x "\./);
      const repeat = await run("grant-customer", "--partner=partner-a", "--customer= x ");
      assert.match(repeat.out, /could already act for customer " x ";/);
      // An invisible character prints as an escape, not as itself (issue #67).
      const hidden = await run("grant-customer", "--partner=partner-b", "--customer=a\u200bb");
      assert.equal(hidden.code, 0, hidden.out);
      assert.match(hidden.out, /may now act for customer "a\\u200bb"\./);
      assert.equal(await grants.allows(PARTNER_B, "a\u200bb"), true);
      assert.equal(await grants.allows(PARTNER_A, " x "), true);
      assert.equal(await grants.allows(PARTNER_A, "x"), false);
      // A customer already granted to another partner: granted, with no warning, since
      // each partner reaches only its own conversations and writes (issue #47).
      await grants.grant(PARTNER_B, CUSTOMER_B, new Date().toISOString());
      const shared = await run("grant-customer", "--partner=partner-a", "--customer=customer-002");
      assert.equal(shared.code, 0, shared.out);
      assert.ok(!shared.out.includes("Warning"), shared.out);
      assert.equal(await grants.allows(PARTNER_A, CUSTOMER_B), true);
      assert.equal(await grants.allows(PARTNER_B, CUSTOMER_B), true);
      // ...but list-customers marks it, for the operator's review (issue #61).
      const sharedList = await run("list-customers", "--partner=partner-a");
      assert.match(
        sharedList.out,
        /^"customer-002" {2}granted \S+ {2}also granted to: partner-b$/m,
      );
      assert.match(sharedList.out, /^" x " {2}granted \S+$/m);
      assert.match(sharedList.out, /2 customer\(s\) for partner partner-a; 1 also granted/);
      // --from-conversations: every customer of the partner's own conversations, nobody else's.
      const conversations = new PostgresPublicConversationStore(pool);
      await conversations.create(conversationRow("own-1", PARTNER_A, "customer-010"));
      await conversations.create(conversationRow("own-2", PARTNER_A, "customer-011"));
      await conversations.create(conversationRow("theirs", PARTNER_B, "customer-012"));
      const bulk = await run("grant-customer", "--partner=partner-a", "--from-conversations");
      assert.equal(bulk.code, 0, bulk.out);
      assert.match(bulk.out, /2 more customer\(s\)/);
      assert.equal(await grants.allows(PARTNER_A, "customer-010"), true);
      assert.equal(await grants.allows(PARTNER_A, "customer-011"), true);
      assert.equal(await grants.allows(PARTNER_A, "customer-012"), false);
      const both = await run(
        "grant-customer",
        "--partner=partner-a",
        "--from-conversations",
        "--customer=x",
      );
      assert.equal(both.code, 2, both.out);
    });
  },
);

test(
  "database mode: the upgrade grants every partner the customers of its own conversations, once",
  { skip, timeout: 30_000 },
  async () => {
    await withSchema(async (pool) => {
      // Data as #48 left it: a named partner (moved, or keys made with --partner) and legacy.
      const conversations = new PostgresPublicConversationStore(pool);
      await conversations.create(conversationRow("named-1", "brookfield-council", CUSTOMER_A));
      await conversations.create(conversationRow("legacy-2", LEGACY_PARTNER_ID, "customer-003"));
      const now = new Date().toISOString();
      const named = newPlatformKey({
        name: "named",
        scope: "runtime",
        now,
        partnerId: "brookfield-council",
      });
      const keys = new PostgresPlatformKeyStore(pool);
      await keys.insert(named.key);
      // The first server of this version starts: its grant table is made now.
      const grants = new PostgresCustomerGrantStore(pool);
      const app = buildApp({
        logger: false,
        ...noFiles,
        publicApi: { keys, publicConversations: conversations, customerGrants: grants },
      });
      try {
        const read = await app.inject({
          method: "GET",
          url: "/public/v1/conversations/named-1",
          headers: { authorization: `Bearer ${named.secret}` },
        });
        assert.equal(read.statusCode, 200, "the named partner is not locked out");
      } finally {
        await app.close();
      }
      assert.deepEqual(
        (await grants.list("brookfield-council")).map((g) => g.customerId),
        [CUSTOMER_A],
      );
      assert.deepEqual(
        (await grants.list(LEGACY_PARTNER_ID)).map((g) => g.customerId),
        ["customer-003"],
      );
      assert.equal(await grants.allows("brookfield-council", "customer-003"), false, "own only");
      // Once only: a revocation survives the next start.
      await grants.revoke("brookfield-council", CUSTOMER_A);
      assert.equal(
        await new PostgresCustomerGrantStore(pool).allows("brookfield-council", CUSTOMER_A),
        false,
      );
    });
  },
);

test(
  "database mode: rows and keys from before partners existed all belong to the one 'legacy' partner",
  { skip },
  async () => {
    await withSchema(async (pool) => {
      // The tables as they were before partner ids: no partner column.
      await pool.query(`
        create table platform_keys (key_id uuid primary key, name text not null,
          scope text not null, secret_hash text not null unique, created_at timestamptz not null,
          expires_at timestamptz, revoked_at timestamptz, last_used_at timestamptz);
        create table public_conversations (id text primary key, conversation_id uuid not null unique,
          customer_id text not null, channel text not null, status text not null,
          assignee_type text not null, assignee_id text, metadata jsonb,
          created_at timestamptz not null, updated_at timestamptz not null);
        insert into platform_keys values ('11111111-1111-4111-8111-111111111111', 'old-key',
          'runtime', 'old-hash', now(), null, null, null);
        insert into public_conversations values ('old-1', gen_random_uuid(), 'customer-001', 'web',
          'open', 'agent', null, null, now(), now());`);
      const keys = new PostgresPlatformKeyStore(pool);
      const conversations = new PostgresPublicConversationStore(pool);
      const now = new Date().toISOString();
      // The key row made before the upgrade reads as legacy and reaches the old conversation.
      const stored = await keys.find("11111111-1111-4111-8111-111111111111");
      assert.equal(stored?.partnerId, LEGACY_PARTNER_ID);
      assert.equal((await keys.findByHash("old-hash"))?.partnerId, LEGACY_PARTNER_ID);
      // A key made after the upgrade names its partner and does not join the legacy data.
      const fresh = newPlatformKey({ name: "new", scope: "runtime", now, partnerId: PARTNER_B });
      await keys.insert(fresh.key);
      assert.equal((await keys.find(fresh.key.keyId))?.partnerId, PARTNER_B);
      assert.ok(await conversations.get(stored!.partnerId, "old-1"), "legacy key reads old row");
      assert.equal(await conversations.get(PARTNER_B, "old-1"), null, "a new partner does not");
      // Issue #49: the upgrade allows the legacy partner the customers it already served,
      // so a working installation is not locked out; nobody else gets them.
      const grants = new PostgresCustomerGrantStore(pool);
      assert.equal(await grants.allows(LEGACY_PARTNER_ID, "customer-001"), true);
      assert.equal(await grants.allows(PARTNER_B, "customer-001"), false);
      // Only when the table is first made: a revocation survives a restart.
      assert.equal(await grants.revoke(LEGACY_PARTNER_ID, "customer-001"), true);
      const restarted = new PostgresCustomerGrantStore(pool);
      assert.equal(await restarted.allows(LEGACY_PARTNER_ID, "customer-001"), false);
    });
  },
);

test(
  "database mode: move-legacy migrates ownership without exhausting its single connection",
  { skip, timeout: 30_000 },
  async () => {
    // A database of its own: servers of other test files running at the same time hold
    // the "API server running" lock on the shared one, and move-legacy rightly refuses there.
    await withDatabase(async (pool, url) => {
      const keys = new PostgresPlatformKeyStore(pool);
      const conversations = new PostgresPublicConversationStore(pool);
      const now = new Date().toISOString();
      const legacy = newPlatformKey({
        name: "legacy",
        scope: "runtime",
        now,
        partnerId: LEGACY_PARTNER_ID,
      });
      const other = newPlatformKey({
        name: "other",
        scope: "runtime",
        now,
        partnerId: PARTNER_B,
      });
      await keys.insert(legacy.key);
      await keys.insert(other.key);
      await conversations.create(conversationRow("legacy-move", LEGACY_PARTNER_ID, CUSTOMER_A));
      await conversations.create(conversationRow("legacy-gone", LEGACY_PARTNER_ID, "customer-003"));
      // The upgrade grants legacy both customers; one is then revoked, and a customer with
      // no conversation yet is granted. The move must hand over exactly the live grants.
      const grants = new PostgresCustomerGrantStore(pool);
      assert.equal(await grants.revoke(LEGACY_PARTNER_ID, "customer-003"), true);
      await grants.grant(LEGACY_PARTNER_ID, "customer-005", now);
      // A write card shown in a legacy conversation (issue #47) goes with it; a web chat one does not.
      const writes = new PostgresWriteRepository(pool);
      const card = (writeId: string, partnerId?: string) => ({
        writeId,
        customerId: CUSTOMER_A,
        ...(partnerId ? { partnerId } : {}),
        write: "giveNotice",
        traceId: randomUUID(),
        createdAt: now,
        expiresAt: now,
        status: "offered" as const,
        options: [],
        undoable: false,
        attempts: 0,
      });
      const legacyWrite = randomUUID();
      const webChatWrite = randomUUID();
      await writes.insert(card(legacyWrite, LEGACY_PARTNER_ID));
      await writes.insert(card(webChatWrite));
      const script = fileURLToPath(new URL("../scripts/platform-key.ts", import.meta.url));
      await promisify(execFile)(
        process.execPath,
        ["--import", "tsx", script, "move-legacy", "--partner=partner-a"],
        { env: { ...process.env, EUNOMIA_DATABASE_URL: url }, timeout: 15_000 },
      );
      assert.equal((await keys.find(legacy.key.keyId))?.partnerId, PARTNER_A);
      assert.equal((await keys.find(other.key.keyId))?.partnerId, PARTNER_B);
      assert.ok(await conversations.get(PARTNER_A, "legacy-move"));
      assert.equal(await conversations.get(LEGACY_PARTNER_ID, "legacy-move"), null);
      // The partner keeps the customers it was serving (issue #49), a revoked one stays
      // revoked (its conversation does not bring it back), and legacy keeps none.
      assert.deepEqual(
        (await grants.list(PARTNER_A)).map((grant) => grant.customerId),
        [CUSTOMER_A, "customer-005"],
      );
      assert.deepEqual(await grants.list(LEGACY_PARTNER_ID), []);
      assert.equal((await writes.get(legacyWrite))?.partnerId, PARTNER_A);
      assert.equal((await writes.get(webChatWrite))?.partnerId, undefined);
    });
  },
);

/**
 * Issue #47: a customer granted to two partners. A write card (a request to
 * give notice) shown in partner A's conversation belongs to A: partner B,
 * also allowed to act for that customer, must not look it up or confirm it,
 * and A must not reach B's. A card shown in the customer's own web chat
 * belongs to the web chat: no partner reaches it. Every refusal is the same
 * 404 as for a write id that does not exist, so nobody learns it is there.
 * Runs against the fictional savings platform on loopback (no paid model).
 */
async function checkPartnerWrites(
  stores: Stores,
  app: Partial<Parameters<typeof buildApp>[0]> = {},
): Promise<void> {
  // The savings installation offers the "give notice" write; this file otherwise runs as a council.
  await withoutEnv(["EUNOMIA_INSTALLATION"], () =>
    withHarness(
      async (h) => {
        const now = new Date().toISOString();
        const a = newPlatformKey({ name: "a", scope: "runtime", now, partnerId: PARTNER_A });
        const b = newPlatformKey({ name: "b", scope: "runtime", now, partnerId: PARTNER_B });
        for (const made of [a, b]) await stores.keys.insert(made.key);
        // The same customer is granted to both partners: the case #47 is about.
        await stores.customerGrants.grant(PARTNER_A, CUSTOMER_A, now);
        await stores.customerGrants.grant(PARTNER_B, CUSTOMER_A, now);
        const as = (secret: string, method: "GET" | "POST", url: string, payload?: object) =>
          h.app.inject({
            method,
            url: `/public/v1${url}`,
            headers: { authorization: `Bearer ${secret}` },
            ...(payload ? { payload } : {}),
          });
        const cardIn = async (secret: string, conversation: string) => {
          const started = await as(secret, "POST", "/conversations", {
            id: conversation,
            customer_id: CUSTOMER_A,
            channel: "api",
          });
          assert.equal(started.statusCode, 201, started.body);
          const answered = await as(secret, "POST", `/conversations/${conversation}/messages`, {
            id: "m-1",
            body: "Give notice on my notice account",
          });
          assert.equal(answered.statusCode, 200, answered.body);
          const card = (answered.json() as { write_request?: { write_id: string } }).write_request;
          assert.ok(card, answered.body);
          return card.write_id;
        };
        const lookUp = (secret: string, writeId: string) =>
          as(secret, "GET", `/writes/${writeId}?customer_id=${CUSTOMER_A}`);
        const press = (secret: string, writeId: string) =>
          as(secret, "POST", `/writes/${writeId}/confirm`, {
            customer_id: CUSTOMER_A,
            account_id: "acc-2001",
          });
        // What a write id that does not exist answers: every refusal must match it exactly.
        const missing = withoutTraceId(await lookUp(a.secret, randomUUID()));
        const refused = async (response: Awaited<ReturnType<typeof lookUp>>) => {
          assert.equal(response.statusCode, 404, response.body);
          assert.deepEqual(withoutTraceId(response), missing);
        };

        const fromA = await cardIn(a.secret, "a-conversation");
        const fromB = await cardIn(b.secret, "b-conversation");
        // B, allowed to act for the same customer, neither sees nor confirms A's card...
        await refused(await lookUp(b.secret, fromA));
        await refused(await press(b.secret, fromA));
        // ...and A does not reach B's either.
        await refused(await lookUp(a.secret, fromB));
        await refused(await press(a.secret, fromB));
        assert.equal(h.sent.length, 0, "nothing was sent to the platform");
        // A's own card works as before: seen, confirmed once.
        assert.equal((await lookUp(a.secret, fromA)).json().status, "offered");
        const done = await press(a.secret, fromA);
        assert.equal(done.statusCode, 200, done.body);
        assert.equal(done.json().status, "done");
        assert.equal(h.sent.length, 1);
        // Once done, still not B's to read or press again.
        await refused(await lookUp(b.secret, fromA));
        await refused(await press(b.secret, fromA));
        assert.equal((await press(b.secret, fromB)).statusCode, 200, "B's own card is B's");
        assert.equal(h.sent.length, 2);

        // A card from the customer's own web chat belongs to the web chat: no partner reaches it.
        const chatted = await h.app.inject({
          method: "POST",
          url: "/v1/chat",
          headers: { authorization: "Bearer demo-customer-001" },
          payload: { message: "I'd like to give notice on my notice account" },
        });
        const webWrite = (chatted.json() as { writeRequest?: { writeId: string } }).writeRequest;
        assert.ok(webWrite, chatted.body);
        for (const secret of [a.secret, b.secret]) {
          await refused(await lookUp(secret, webWrite.writeId));
          await refused(await press(secret, webWrite.writeId));
        }
        assert.equal(h.sent.length, 2, "no partner's press reached the platform");
        // The signed-in customer still has their own web chat card.
        const own = await h.app.inject({
          method: "GET",
          url: `/v1/writes/${webWrite.writeId}`,
          headers: { authorization: "Bearer demo-customer-001" },
        });
        assert.equal(own.statusCode, 200, own.body);
        // ...and every write of their own, a card a partner showed included: they are the customer.
        const shownByA = await cardIn(a.secret, "a-conversation-2");
        const signedIn = { authorization: "Bearer demo-customer-001" };
        const seenByCustomer = await h.app.inject({
          method: "GET",
          url: `/v1/writes/${shownByA}`,
          headers: signedIn,
        });
        assert.equal(seenByCustomer.statusCode, 200, seenByCustomer.body);
        const pressedByCustomer = await h.app.inject({
          method: "POST",
          url: `/v1/writes/${shownByA}/confirm`,
          headers: signedIn,
          payload: { accountId: "acc-2001" },
        });
        assert.equal(pressedByCustomer.statusCode, 200, pressedByCustomer.body);
        assert.equal(h.sent.length, 3);

        // A request that needs a reviewer's approval: the same words from both partners for
        // the customer they share make one pending approval each, never one reused for the other.
        const approvalReference = async (secret: string, conversation: string) => {
          const answered = await as(secret, "POST", `/conversations/${conversation}/messages`, {
            id: "m-approval",
            body: "Run a projection simulation",
          });
          assert.equal(answered.statusCode, 200, answered.body);
          const reference = /\(Reference ([0-9a-f]{8})\)/.exec(answered.json().body)?.[1];
          assert.ok(reference, answered.body);
          return reference;
        };
        assert.notEqual(
          await approvalReference(a.secret, "a-conversation"),
          await approvalReference(b.secret, "b-conversation"),
        );
      },
      { app: { publicApi: stores, ...app } },
    ),
  );
}

test("memory: a customer granted to two partners: neither reaches the other's writes", async () => {
  await withoutEnv(["EUNOMIA_DATABASE_URL"], () =>
    checkPartnerWrites({
      keys: new MemoryPlatformKeyStore(),
      publicConversations: new MemoryPublicConversationStore(),
      customerGrants: new MemoryCustomerGrantStore(),
    }),
  );
});

test(
  "database mode: a customer granted to two partners: neither reaches the other's writes",
  { skip, timeout: 60_000 },
  async () => {
    // A database of its own: the server takes the "API server running" lock.
    await withDatabase(async (pool) => {
      await checkPartnerWrites(
        {
          keys: new PostgresPlatformKeyStore(pool),
          publicConversations: new PostgresPublicConversationStore(pool),
          customerGrants: new PostgresCustomerGrantStore(pool),
        },
        noFiles,
      );
    });
  },
);

test(
  "database mode: the upgrade gives existing writes their conversation's partner, others none",
  { skip, timeout: 30_000 },
  async () => {
    await withSchema(async (pool) => {
      // A partner conversation with one answered turn, made before this version.
      const publicConversations = new PostgresPublicConversationStore(pool);
      const row = conversationRow("upgrade-1", PARTNER_A, CUSTOMER_A);
      await publicConversations.create(row);
      const history = new PostgresConversationStore(pool);
      const turnTrace = randomUUID();
      await history.appendTurn(row.conversationId, CUSTOMER_A, {
        at: new Date().toISOString(),
        traceId: turnTrace,
        userMessage: "Give notice",
        reply: "Here is the card.",
        intent: "write",
        toolCalled: null,
        card: null,
        context: null,
      } as unknown as Parameters<PostgresConversationStore["appendTurn"]>[2]);
      // The write table as it was: no partner column. One write from that turn, one
      // whose turn is in no partner conversation (web chat).
      await pool.query(`create table platform_writes (write_id text primary key,
        customer_id text not null, status text not null, attempts integer not null,
        created_at timestamptz not null, record jsonb not null,
        schema_version integer not null default 1)`);
      const oldWrite = (writeId: string, traceId: string) =>
        pool.query(`insert into platform_writes values ($1, $2, 'offered', 0, now(), $3, 1)`, [
          writeId,
          CUSTOMER_A,
          JSON.stringify({ writeId, customerId: CUSTOMER_A, traceId }),
        ]);
      const viaPartner = randomUUID();
      const viaWebChat = randomUUID();
      await oldWrite(viaPartner, turnTrace);
      await oldWrite(viaWebChat, randomUUID());
      const writes = new PostgresWriteRepository(pool);
      assert.equal((await writes.get(viaPartner))?.partnerId, PARTNER_A);
      assert.equal((await writes.get(viaWebChat))?.partnerId, undefined, "no partner: web chat");
      // Once only: a later start does not fill in rows again.
      await pool.query("update platform_writes set partner_id = null where write_id = $1", [
        viaPartner,
      ]);
      assert.equal((await new PostgresWriteRepository(pool).get(viaPartner))?.partnerId, undefined);
    });
  },
);

/**
 * A database of its own (the "API server running" lock is per database, so servers
 * of other tests running at the same time must not be seen by these), dropped after.
 */
async function withDatabase(run: (pool: pg.Pool, url: string) => Promise<void>): Promise<void> {
  const name = `partner_lock_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const url = new URL(databaseUrl ?? "");
  url.pathname = `/${name}`;
  const saved = process.env.EUNOMIA_DATABASE_URL;
  await admin.query(`create database ${name}`);
  const pool = new pg.Pool({ connectionString: url.toString() });
  pool.on("error", () => undefined); // dropped with its sessions still open
  try {
    process.env.EUNOMIA_DATABASE_URL = url.toString();
    await run(pool, url.toString());
  } finally {
    if (saved === undefined) delete process.env.EUNOMIA_DATABASE_URL;
    else process.env.EUNOMIA_DATABASE_URL = saved;
    await pool.end();
    await admin.query(`drop database if exists ${name} with (force)`);
    await admin.end();
  }
}

/** Runs `platform-key move-legacy` as its own process, as an operator would. */
const runMoveLegacy = (url: string, env: Record<string, string> = {}) =>
  promisify(execFile)(
    process.execPath,
    [
      "--import",
      "tsx",
      fileURLToPath(new URL("../scripts/platform-key.ts", import.meta.url)),
      "move-legacy",
      "--partner=partner-a",
    ],
    { env: { ...process.env, EUNOMIA_DATABASE_URL: url, ...env }, timeout: 30_000 },
  ).then(
    (done) => ({ code: 0, out: done.stdout + done.stderr }),
    (error: { code?: number; stdout?: string; stderr?: string }) => ({
      code: error.code ?? 1,
      out: `${error.stdout ?? ""}${error.stderr ?? ""}`,
    }),
  );

/** One legacy key and one legacy conversation, for the move-legacy tests. */
async function seedLegacy(pool: pg.Pool, id: string) {
  const keys = new PostgresPlatformKeyStore(pool);
  const conversations = new PostgresPublicConversationStore(pool);
  const now = new Date().toISOString();
  const legacy = newPlatformKey({ name: id, scope: "runtime", now, partnerId: LEGACY_PARTNER_ID });
  await keys.insert(legacy.key);
  await conversations.create({
    id,
    conversationId: randomUUID(),
    partnerId: LEGACY_PARTNER_ID,
    customerId: CUSTOMER_A,
    channel: "web",
    status: "open",
    assigneeType: "agent",
    assigneeId: null,
    metadata: null,
    createdAt: now,
    updatedAt: now,
  });
  return { keys, conversations, keyId: legacy.key.keyId };
}

test(
  "database mode: move-legacy refuses while an API server runs, even an idle one, then moves",
  { skip, timeout: 90_000 },
  async () => {
    await withDatabase(async (pool, url) => {
      const { keys, conversations, keyId } = await seedLegacy(pool, "legacy-gate");
      await withTempDir("eunomia-move-legacy-", async (dir) => {
        const app = buildApp({ logger: false, ...noFiles, approvalStorePath: join(dir, "a.json") });
        try {
          await app.ready(); // the server takes its "running" lock here
          // Idle: longer than the pool's idle timeout (10 s), the case a connection count missed.
          await new Promise((resolve) => setTimeout(resolve, 11_000));
          const refused = await runMoveLegacy(url);
          assert.equal(refused.code, 2, refused.out);
          assert.match(refused.out, /Stop every Eunomia API server first/);
          assert.equal((await keys.find(keyId))?.partnerId, LEGACY_PARTNER_ID);
          assert.ok(await conversations.get(LEGACY_PARTNER_ID, "legacy-gate"), "nothing moved");
        } finally {
          await app.close();
        }
      });
      // The server has closed (its lock is gone): now it moves and says it checked.
      const moved = await runMoveLegacy(url);
      assert.equal(moved.code, 0, moved.out);
      assert.match(
        moved.out,
        /Moved 1 key\(s\) and 1 conversation\(s\) .*granted it 1 customer\(s\); 0 legacy rows left/,
      );
      assert.equal((await keys.find(keyId))?.partnerId, PARTNER_A);
      assert.ok(await conversations.get(PARTNER_A, "legacy-gate"));
    });
  },
);

test(
  "database mode: move-legacy gives a plain message and exit 2 when the tables stay busy",
  { skip, timeout: 60_000 },
  async () => {
    await withDatabase(async (pool, url) => {
      const { keys, keyId } = await seedLegacy(pool, "legacy-busy");
      // Another program is in the middle of a transaction that has read the conversations.
      const busy = await pool.connect();
      try {
        await busy.query("begin");
        await busy.query("select * from public_conversations");
        const result = await runMoveLegacy(url, { EUNOMIA_MOVE_LEGACY_LOCK_TIMEOUT_MS: "500" });
        assert.equal(result.code, 2, result.out);
        assert.match(result.out, /Could not get the tables within 0\.5 seconds/);
        assert.ok(!result.out.includes("    at "), "no stack trace is shown");
        assert.equal((await keys.find(keyId))?.partnerId, LEGACY_PARTNER_ID, "nothing changed");
      } finally {
        await busy.query("rollback");
        busy.release();
      }
    });
  },
);

const PRESENCE_LOCK_NUMBER = 4_242_008;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Polls until `check` is true, up to `ms`; fails with `what` otherwise. */
async function eventually(check: () => Promise<boolean>, what: string, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(100);
  }
  assert.fail(`never happened: ${what}`);
}
/**
 * Session ids (pids) holding the "API server running" lock in this test's own database
 * (pg_locks lists every database on the server, and other test files run alongside).
 */
const lockHolders = async (pool: pg.Pool) =>
  (
    await pool.query<{ pid: number }>(
      `select pid from pg_locks where locktype = 'advisory' and objid = $1 and mode = 'ShareLock'
       and granted and database = (select oid from pg_database where datname = current_database())`,
      [PRESENCE_LOCK_NUMBER],
    )
  ).rows.map((row) => row.pid);

test(
  "database mode: a server that loses its lock answers 503 and not ready until it retakes it",
  { skip, timeout: 90_000 },
  async () => {
    await withDatabase(async (pool, url) => {
      await withTempDir("eunomia-lock-lost-", async (dir) => {
        const app = buildApp({ logger: false, ...noFiles, approvalStorePath: join(dir, "a.json") });
        const publicStatus = async () =>
          (await app.inject({ method: "GET", url: "/public/v1/conversations/x" })).statusCode;
        try {
          await app.ready();
          const mine = await lockHolders(pool);
          assert.equal(mine.length, 1, "the server holds the lock once it is ready");
          assert.equal(await publicStatus(), 401, "served (no key given, so not signed in)");
          assert.equal((await runMoveLegacy(url)).code, 2, "refused while the lock is held");
          // The lock session ends, as in a network blip or a database restart.
          await pool.query("select pg_terminate_backend($1)", [mine[0]]);
          await eventually(
            async () => (await publicStatus()) === 503,
            "503 while the lock is lost",
          );
          const body = (
            await app.inject({ method: "GET", url: "/public/v1/conversations/x" })
          ).json();
          assert.equal(body.code, "unavailable");
          assert.equal((await app.inject({ method: "GET", url: "/ready" })).statusCode, 503);
          // The server retakes it by itself, and is served and seen again.
          await eventually(async () => (await publicStatus()) === 401, "served again");
          assert.equal((await lockHolders(pool)).length, 1);
          await eventually(
            async () => (await app.inject({ method: "GET", url: "/ready" })).statusCode === 200,
            "ready again",
          );
          assert.equal((await runMoveLegacy(url)).code, 2, "refused again once retaken");
        } finally {
          await app.close();
        }
      });
    });
  },
);

test(
  "database mode: a server that starts while a move holds the lock is paused, then served",
  { skip, timeout: 60_000 },
  async () => {
    await withDatabase(async (pool, url) => {
      // What move-legacy holds while it works: the lock, exclusively.
      const mover = new pg.Client({ connectionString: url });
      await mover.connect();
      await mover.query("select pg_advisory_lock($1)", [PRESENCE_LOCK_NUMBER]);
      await withTempDir("eunomia-lock-wait-", async (dir) => {
        const app = buildApp({ logger: false, ...noFiles, approvalStorePath: join(dir, "a.json") });
        try {
          await app.ready(); // starts at once, without the lock
          const status = async () =>
            (await app.inject({ method: "GET", url: "/public/v1/conversations/x" })).statusCode;
          assert.equal(await status(), 503);
          await mover.end(); // the move is over: the lock is free
          await eventually(async () => (await status()) === 401, "served after the move");
        } finally {
          await app.close();
        }
      });
    });
  },
);

test(
  "database mode: a server started while the database is unreachable takes the lock once it is back",
  { skip, timeout: 60_000 },
  async () => {
    await withDatabase(async (pool, url) => {
      // A forwarder in front of the database that is not listening yet.
      const free = createServer();
      await new Promise<void>((resolve) => free.listen(0, "127.0.0.1", resolve));
      const port = (free.address() as { port: number }).port;
      await new Promise((resolve) => free.close(resolve));
      const proxied = new URL(url);
      proxied.hostname = "127.0.0.1";
      proxied.port = String(port);
      const real = new URL(url);
      let forwarder: Server | null = null;
      const saved = process.env.EUNOMIA_DATABASE_URL;
      process.env.EUNOMIA_DATABASE_URL = proxied.toString();
      await withTempDir("eunomia-lock-late-", async (dir) => {
        const app = buildApp({ logger: false, ...noFiles, approvalStorePath: join(dir, "a.json") });
        try {
          await app.ready(); // the database is not there: the server still starts
          assert.equal((await app.inject({ method: "GET", url: "/ready" })).statusCode, 503);
          assert.equal(
            (await app.inject({ method: "GET", url: "/public/v1/conversations/x" })).statusCode,
            503,
          );
          forwarder = createServer((client) => {
            const upstream = connect(Number(real.port), real.hostname);
            client.on("error", () => upstream.destroy());
            upstream.on("error", () => client.destroy());
            client.pipe(upstream).pipe(client);
          });
          await new Promise<void>((resolve) => forwarder!.listen(port, "127.0.0.1", resolve));
          await eventually(async () => (await lockHolders(pool)).length === 1, "lock taken");
          await eventually(
            async () =>
              (await app.inject({ method: "GET", url: "/public/v1/conversations/x" }))
                .statusCode === 401,
            "served once the database is back",
          );
          assert.equal((await runMoveLegacy(url)).code, 2, "move-legacy now sees the server");
        } finally {
          await app.close();
          forwarder?.close();
          if (saved === undefined) delete process.env.EUNOMIA_DATABASE_URL;
          else process.env.EUNOMIA_DATABASE_URL = saved;
        }
      });
    });
  },
);

test(
  "database mode: move-legacy refuses a lock wait of 0 or a fraction instead of waiting for ever",
  { skip, timeout: 30_000 },
  async () => {
    for (const bad of ["0", "0.4", "-1", "abc"]) {
      const result = await runMoveLegacy(databaseUrl ?? "", {
        EUNOMIA_MOVE_LEGACY_LOCK_TIMEOUT_MS: bad,
      });
      assert.equal(result.code, 2, `${bad}: ${result.out}`);
      assert.match(result.out, /whole number of milliseconds, 1 or more/);
    }
  },
);

/**
 * A forwarder between the server and the database that misbehaves on the lock connection
 * only, the way a network or a pooler can:
 * - `cutLock()` ends the database side and leaves the server's side open and quiet (even a
 *   goodbye from the server is never answered), which no error ever reports, as a firewall does;
 * - `unlockOnLock()` slips `pg_advisory_unlock_shared` into the live lock connection and hides
 *   the answer, as a pooler that resets the session does: the connection lives, the lock is gone.
 * Every other connection (the server's pool) is forwarded untouched.
 */
async function startForwarder(pool: pg.Pool, url: string) {
  const real = new URL(url);
  interface Pair {
    client: Socket;
    upstream: Socket;
    silent: boolean;
    /** While a slipped-in query is answered: the bytes not yet hidden, else null. */
    hiding: Buffer | null;
    hidden?: () => void;
    /**
     * The database session (backend pid) behind this connection, read from PostgreSQL's own
     * startup reply as it passes through, so no port as the database sees it is relied on
     * (behind Docker's port mapping, those differ from ours).
     */
    pid: number | null;
    /** Startup reply bytes not yet read, until the pid is found. */
    startup: Buffer;
  }
  const pairs: Pair[] = [];
  // allowHalfOpen: the forwarder decides when the server's side ends (in silence: never).
  const forwarder = createServer({ allowHalfOpen: true }, (client) => {
    const upstream = connect(Number(real.port), real.hostname);
    const pair: Pair = {
      client,
      upstream,
      silent: false,
      hiding: null,
      pid: null,
      startup: Buffer.alloc(0),
    };
    pairs.push(pair);
    client.on("error", () => undefined);
    upstream.on("error", () => undefined);
    client.on("data", (chunk: Buffer) => {
      if (!pair.silent) upstream.write(chunk);
    });
    client.on("end", () => {
      if (!pair.silent) upstream.end();
    });
    upstream.on("end", () => {
      if (!pair.silent) client.end();
    });
    upstream.on("close", () => {
      if (!pair.silent) client.destroy();
    });
    upstream.on("data", (chunk: Buffer) => {
      if (pair.pid === null) {
        // Each message: a type byte, then its length (which counts itself). BackendKeyData
        // ("K") carries the session's pid first; every message before it is typed too.
        let rest = Buffer.concat([pair.startup, chunk]);
        while (pair.pid === null && rest.length >= 5 && rest.length >= 1 + rest.readInt32BE(1)) {
          if (rest[0] === "K".charCodeAt(0)) pair.pid = rest.readInt32BE(5);
          rest = rest.subarray(1 + rest.readInt32BE(1));
        }
        pair.startup = pair.pid === null ? rest : Buffer.alloc(0);
      }
      if (pair.silent) return;
      if (!pair.hiding) {
        client.write(chunk);
        return;
      }
      // Hide every message up to
      // and including ReadyForQuery ("Z"), which ends the answer to the slipped-in query.
      let rest = Buffer.concat([pair.hiding, chunk]);
      while (rest.length >= 5 && rest.length >= 1 + rest.readInt32BE(1)) {
        const type = String.fromCharCode(rest[0]!);
        rest = rest.subarray(1 + rest.readInt32BE(1));
        if (type === "Z") {
          pair.hiding = null;
          if (rest.length > 0) client.write(rest);
          pair.hidden?.();
          return;
        }
      }
      pair.hiding = rest;
    });
  });
  await new Promise<void>((resolve) => forwarder.listen(0, "127.0.0.1", resolve));
  const proxied = new URL(url);
  proxied.hostname = "127.0.0.1";
  proxied.port = String((forwarder.address() as { port: number }).port);
  /** The live pair carrying the lock, matched on the session pid PostgreSQL reported to it. */
  const lockPair = async (): Promise<Pair> => {
    const [pid] = await lockHolders(pool);
    const pair = pairs.find(
      (each) => !each.upstream.destroyed && !each.client.destroyed && each.pid === pid,
    );
    assert.ok(pair, "the lock connection goes through the forwarder");
    return pair;
  };
  return {
    url: proxied.toString(),
    async cutLock(): Promise<void> {
      const pair = await lockPair();
      pair.silent = true;
      pair.upstream.destroy(); // the database side goes
    },
    /** The path works again: the server's side of a cut connection is closed at last. */
    heal(): void {
      for (const pair of pairs) if (pair.silent) pair.client.destroy();
    },
    async unlockOnLock(): Promise<void> {
      const pair = await lockPair();
      const sql = Buffer.from(`select pg_advisory_unlock_shared(${PRESENCE_LOCK_NUMBER})\0`);
      const header = Buffer.alloc(5);
      header.write("Q", 0); // a simple query message
      header.writeInt32BE(4 + sql.length, 1);
      const done = new Promise<void>((resolve) => {
        pair.hidden = resolve;
      });
      pair.hiding = Buffer.alloc(0);
      pair.upstream.write(Buffer.concat([header, sql]));
      await done;
    },
    close(): void {
      forwarder.close();
      for (const pair of pairs) {
        pair.client.destroy();
        pair.upstream.destroy();
      }
    },
  };
}

/** Runs `run` with EUNOMIA_DATABASE_URL pointing through a fresh forwarder. */
async function withForwarder(
  pool: pg.Pool,
  url: string,
  run: (forwarder: Awaited<ReturnType<typeof startForwarder>>) => Promise<void>,
): Promise<void> {
  const forwarder = await startForwarder(pool, url);
  const saved = process.env.EUNOMIA_DATABASE_URL;
  process.env.EUNOMIA_DATABASE_URL = forwarder.url;
  try {
    await run(forwarder);
  } finally {
    forwarder.close();
    if (saved === undefined) delete process.env.EUNOMIA_DATABASE_URL;
    else process.env.EUNOMIA_DATABASE_URL = saved;
  }
}

test(
  "database mode: a lock connection cut silently (as a firewall does) is noticed within seconds and retaken",
  { skip, timeout: 90_000 },
  async () => {
    await withDatabase(async (pool, url) => {
      await withForwarder(pool, url, async (forwarder) => {
        await withTempDir("eunomia-lock-silent-", async (dir) => {
          const app = buildApp({
            logger: false,
            ...noFiles,
            approvalStorePath: join(dir, "a.json"),
          });
          const status = async () =>
            (await app.inject({ method: "GET", url: "/public/v1/conversations/x" })).statusCode;
          try {
            await app.ready();
            assert.equal(await status(), 401);
            assert.equal((await lockHolders(pool)).length, 1);
            await forwarder.cutLock();
            await eventually(
              async () => (await lockHolders(pool)).length === 0,
              "database freed it",
            );
            // Nothing was reported to the server; it must find out by itself, in seconds.
            await eventually(async () => (await status()) === 503, "paused", 12_000);
            assert.equal((await app.inject({ method: "GET", url: "/ready" })).statusCode, 503);
            forwarder.heal();
            await eventually(async () => (await lockHolders(pool)).length === 1, "lock retaken");
            await eventually(async () => (await status()) === 401, "served again");
            assert.equal((await runMoveLegacy(url)).code, 2, "move-legacy sees it again");
          } finally {
            await app.close();
          }
        });
      });
    });
  },
);

test(
  "database mode: stopping a server whose lock connection was just cut silently does not hang",
  { skip, timeout: 60_000 },
  async () => {
    await withDatabase(async (pool, url) => {
      await withForwarder(pool, url, async (forwarder) => {
        await withTempDir("eunomia-lock-stop-", async (dir) => {
          // A check far in the future: the cut is surely not noticed before the stop.
          const app = buildApp({
            logger: false,
            ...noFiles,
            approvalStorePath: join(dir, "a.json"),
            presenceHeartbeatMs: 600_000,
          });
          let closed = false;
          try {
            await app.ready();
            await forwarder.cutLock();
            await eventually(
              async () => (await lockHolders(pool)).length === 0,
              "database freed it",
            );
            const status = await app.inject({ method: "GET", url: "/public/v1/conversations/x" });
            assert.equal(status.statusCode, 401, "the server has not noticed the cut yet");
            const started = Date.now();
            let giveUp: NodeJS.Timeout | undefined;
            const finished = await Promise.race([
              app.close().then(() => true),
              new Promise<false>((resolve) => {
                giveUp = setTimeout(() => resolve(false), 5_000);
              }),
            ]);
            clearTimeout(giveUp);
            assert.ok(finished, "app.close() still waiting after 5 seconds");
            closed = true;
            const took = Date.now() - started;
            assert.ok(took < 3_000, `app.close() took ${took} ms`);
          } finally {
            if (!closed) {
              forwarder.heal(); // lets a hung close finish so the test run can end
              await app.close();
            }
          }
        });
      });
    });
  },
);

test(
  "database mode: a lock released while its connection lives is noticed on the next check, then retaken",
  { skip, timeout: 60_000 },
  async () => {
    await withDatabase(async (pool, url) => {
      await withForwarder(pool, url, async (forwarder) => {
        await withTempDir("eunomia-lock-released-", async (dir) => {
          const heartbeatMs = 1_500;
          const app = buildApp({
            logger: false,
            ...noFiles,
            approvalStorePath: join(dir, "a.json"),
            presenceHeartbeatMs: heartbeatMs,
          });
          const status = async () =>
            (await app.inject({ method: "GET", url: "/public/v1/conversations/x" })).statusCode;
          try {
            await app.ready();
            assert.equal(await status(), 401);
            const [before] = await lockHolders(pool);
            await forwarder.unlockOnLock();
            const released = Date.now();
            // The lock is gone, but its session (connection) is alive: only the lock-table check sees it.
            assert.equal((await lockHolders(pool)).length, 0, "the lock was released");
            const alive = await pool.query(
              "select 1 from pg_stat_activity where pid = $1 and datname = current_database()",
              [before],
            );
            assert.equal(alive.rowCount, 1, "the lock connection is still alive");
            await eventually(async () => (await status()) === 503, "paused", 10_000);
            const noticed = Date.now() - released;
            // Noticed on the shortened check, well before the default 5-second one would run.
            assert.ok(noticed < heartbeatMs + 1_000, `noticed after ${noticed} ms`);
            assert.equal((await app.inject({ method: "GET", url: "/ready" })).statusCode, 503);
            await eventually(async () => (await status()) === 401, "served again");
            const after = await lockHolders(pool);
            assert.equal(after.length, 1, "lock retaken");
            assert.notEqual(after[0], before, "on a new connection");
          } finally {
            await app.close();
          }
        });
      });
    });
  },
);
