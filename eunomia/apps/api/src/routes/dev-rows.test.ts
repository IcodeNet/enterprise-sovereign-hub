/**
 * Rows from played turns (docs/scenario-player-loop.md, step 7), on a copy
 * of Brookfield's folder: a played turn becomes a draft row read from the
 * server's own record; drafts neither run nor change the dataset's version;
 * a seen turn is never held-out; activation changes one line only.
 */
import assert from "node:assert/strict";
import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { checkBundle, fillPlaceholders, loadBundle } from "@eunomia/knowledge";
import Fastify from "fastify";
import { JsonConversationStore, type Conversation } from "../conversation/store.js";
import { CLIENTS_DIR } from "../shared/installation-paths.js";
import { loadScoredSets } from "../scoring/scored-sets.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { registerDevRowRoutes } from "./dev-rows.js";

function memoryConversations() {
  let rows: Conversation[] = [];
  return new JsonConversationStore({
    list: async () => structuredClone(rows),
    save: async (next) => {
      rows = structuredClone(next);
    },
  });
}

const played = (traceId: string, userMessage: string) => ({
  at: "2026-11-18T10:00:00.000Z",
  traceId,
  userMessage,
  reply: "Here is what I found.",
  intent: "faq",
  toolCalled: "searchFaq",
  card: null,
});

test("a played turn becomes a draft row; a person activates it; a seen turn is never held-out", async () => {
  await withTempDir("eunomia-dev-rows-", async (dir) => {
    const clients = join(dir, "clients");
    await cp(join(CLIENTS_DIR, "brookfield"), join(clients, "brookfield"), { recursive: true });
    const conversations = memoryConversations();
    await conversations.appendTurn(
      "c1",
      "customer-001",
      played("t-behind", "Am I behind on my council tax?"),
    );
    await conversations.appendTurn("c1", "customer-001", played("t-pay", "Can I pay by card?"));
    await conversations.appendTurn("c2", "customer-002", played("t-other", "What's my band?"));
    const app = Fastify();
    registerDevRowRoutes(app, true, {
      conversations,
      clientsDir: clients,
      installation: () => "brookfield",
      now: () => "2026-11-18T10:00:00.000Z",
    });
    await app.ready();
    const call = (method: "GET" | "POST", url: string, payload?: object) =>
      app.inject({
        method,
        url,
        headers: { authorization: "Bearer demo-customer-001" },
        ...(payload ? { payload } : {}),
      });
    const recordFile = join(clients, "brookfield", "datasets", "record-turns.jsonl");
    const before = await readFile(recordFile, "utf8");
    const version = async () =>
      (await loadScoredSets(clients, "brookfield")).find((s) => s.file === "record-turns.jsonl")!
        .datasetVersion;
    const versionBefore = await version();
    const add = (payload: object) =>
      call("POST", "/v1/dev/rows", {
        traceId: "t-behind",
        file: "record-turns.jsonl",
        split: "dev",
        expected: { recordTool: "getCouncilTaxBalance" },
        note: "a balance question in other words reached the FAQ",
        addedBy: "developer",
        ...payload,
      });
    try {
      const added = await add({});
      assert.equal(added.statusCode, 201, added.body);
      const { id } = added.json() as { id: string };
      const after = await readFile(recordFile, "utf8");
      assert.ok(after.startsWith(before), "every existing line is left as it was");
      const row = JSON.parse(after.trim().split("\n").at(-1)!) as {
        input: { question: string; customer: string };
        metadata: { status: string; split: string; provenance: { sourceRef: string } };
      };
      assert.deepEqual(row.input, {
        question: "Am I behind on my council tax?",
        customer: "customer-001",
      });
      assert.deepEqual([row.metadata.status, row.metadata.split], ["draft", "dev"]);
      assert.match(row.metadata.provenance.sourceRef, /trace t-behind/);
      assert.equal(await version(), versionBefore, "a draft does not change the dataset's version");

      assert.equal((await add({})).statusCode, 409, "the same question twice is refused");
      const heldOut = await add({ split: "held-out" });
      assert.equal(heldOut.statusCode, 400);
      assert.match(heldOut.json().error, /cannot be held-out/);
      assert.equal(
        (await add({ traceId: "t-pay", expected: { recordTool: "getSecrets" } })).statusCode,
        400,
      );
      assert.equal((await add({ traceId: "t-other" })).statusCode, 404, "another customer's turn");

      // An FAQ row names the passages it needs as the card shows them.
      const bundle = await loadBundle(`${join(clients, "brookfield")}/`);
      const passage = fillPlaceholders(checkBundle(bundle).units[0]!.question, bundle.placeholders);
      const unknown = await add({
        traceId: "t-pay",
        file: "faq-turns.jsonl",
        expected: { requiredPassages: ["Can I pay with seashells?"] },
      });
      assert.equal(unknown.statusCode, 400);
      const faq = await add({
        traceId: "t-pay",
        file: "faq-turns.jsonl",
        expected: { requiredPassages: [passage] },
      });
      assert.equal(faq.statusCode, 201, faq.body);

      const listed = (await call("GET", "/v1/dev/rows")).json() as {
        sets: Array<{ file: string; drafts: Array<{ id: string }>; recordTools?: string[] }>;
      };
      const records = listed.sets.find((s) => s.file === "record-turns.jsonl")!;
      assert.deepEqual(
        records.drafts.map((d) => d.id),
        [id],
      );
      assert.deepEqual(records.recordTools, ["getCouncilTaxBalance", "getBinDay"]);

      const activated = await call("POST", "/v1/dev/rows/activate", {
        file: "record-turns.jsonl",
        id,
      });
      assert.equal(activated.statusCode, 200, activated.body);
      assert.notEqual(
        await version(),
        versionBefore,
        "an active row changes the dataset's version",
      );
      assert.ok((await readFile(recordFile, "utf8")).startsWith(before));
      assert.equal(
        (await call("POST", "/v1/dev/rows/activate", { file: "record-turns.jsonl", id }))
          .statusCode,
        409,
        "only a draft can be activated",
      );
      assert.equal(
        (await call("POST", "/v1/dev/rows/activate", { file: "record-turns.jsonl", id: "nope" }))
          .statusCode,
        404,
      );
      // A held-out draft (written by hand) is never listed nor activated from here.
      const heldDraft = JSON.stringify({
        id: "brookfield-record-held-draft",
        input: { question: "a held-out question", customer: "customer-001" },
        expected_output: { recordTool: null },
        metadata: {
          status: "draft",
          kind: "near-miss",
          split: "held-out",
          provenance: { source: "test" },
        },
      });
      await writeFile(recordFile, `${await readFile(recordFile, "utf8")}${heldDraft}\n`);
      const relisted = (await call("GET", "/v1/dev/rows")).json() as {
        sets: Array<{ file: string; drafts: Array<{ id: string }> }>;
      };
      assert.ok(!JSON.stringify(relisted).includes("held-draft"));
      const heldActivate = await call("POST", "/v1/dev/rows/activate", {
        file: "record-turns.jsonl",
        id: "brookfield-record-held-draft",
      });
      assert.equal(heldActivate.statusCode, 400);
      assert.match(heldActivate.json().error, /held-out rows are activated by hand/);
    } finally {
      await app.close();
    }
  });
});

test("rows from turns are off wherever developer tools are off", async () => {
  const app = Fastify();
  registerDevRowRoutes(app, false, { conversations: memoryConversations() });
  await app.ready();
  const response = await app.inject({
    method: "GET",
    url: "/v1/dev/rows",
    headers: { authorization: "Bearer demo-customer-001" },
  });
  assert.equal(response.statusCode, 404);
  await app.close();
});
