/**
 * Tries per row (docs/scenario-player-loop.md, step 6), with a stand-in for
 * the chat route that answers like a varying live model: a row passes only if
 * every try passes, and a run a model shaped with one try is not compared.
 */
import assert from "node:assert/strict";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import Fastify from "fastify";
import { ExperimentFileStore } from "../dev/experiments.js";
import { CLIENTS_DIR } from "../dev/labels.js";
import { withTempDir } from "../shared/test-temp-dir.js";
import { JsonConversationStore, type Conversation } from "../conversation/store.js";
import { registerDevExperimentRoutes, type PlayTurn } from "./dev-experiments.js";

function memoryConversations() {
  let rows: Conversation[] = [];
  return new JsonConversationStore({
    list: async () => structuredClone(rows),
    save: async (next) => {
      rows = structuredClone(next);
    },
  });
}

const ROWS = [
  { id: "t-steady", question: "What's my council tax balance?" },
  { id: "t-wobbly", question: "How much council tax do I owe?" },
].map((r) =>
  JSON.stringify({
    id: r.id,
    input: { question: r.question, customer: "customer-001" },
    expected_output: { recordTool: "getCouncilTaxBalance" },
    metadata: { status: "active", kind: "record", split: "dev", provenance: { source: "test" } },
  }),
);
const RIGHT =
  "You have £842.50 left to pay on your council tax this year (band C). Your next instalment of £168.50 is due on 1 December 2026.";

test("a row passes only if every try passes; one try of a model-shaped run is not compared", async () => {
  await withTempDir("eunomia-scored-tries-", async (dir) => {
    const clients = join(dir, "clients");
    await mkdir(join(clients, "brookfield", "datasets"), { recursive: true });
    await cp(
      join(CLIENTS_DIR, "brookfield", "instance.json"),
      join(clients, "brookfield", "instance.json"),
    );
    await cp(join(CLIENTS_DIR, "brookfield", "records"), join(clients, "brookfield", "records"), {
      recursive: true,
    });
    await writeFile(
      join(clients, "brookfield", "datasets", "record-turns.jsonl"),
      `${ROWS.join("\n")}\n`,
    );
    let wobble = 0;
    const asked: string[] = [];
    const playTurn: PlayTurn = async (_token, payload) => {
      asked.push(payload.mode);
      // The wobbly question is answered wrongly on every other try, as a live model might.
      const wrong = payload.message.includes("owe") && wobble++ % 2 === 1;
      return {
        status: 200,
        body: {
          intent: "record",
          toolCalled: "getCouncilTaxBalance",
          reply: wrong ? "You have £0.00 left to pay." : RIGHT,
          classifier: "test-model",
          traceId: `t-${asked.length}`,
        },
      };
    };
    const app = Fastify();
    let n = 0;
    registerDevExperimentRoutes(app, true, {
      conversations: memoryConversations(),
      experiments: new ExperimentFileStore(join(dir, "files")),
      installation: () => "brookfield",
      clientsDir: clients,
      playTurn,
      newRunId: () => `run-${++n}`,
      code: () => ({ commit: "abc", uncommitted: false }),
    });
    await app.ready();
    const call = (method: "GET" | "POST", url: string, payload?: object) =>
      app.inject({
        method,
        url,
        headers: { authorization: "Bearer demo-customer-001" },
        ...(payload ? { payload } : {}),
      });
    try {
      const id = (await call("POST", "/v1/dev/experiments", { name: "Tries" })).json().id as string;
      const r1 = (await call("POST", `/v1/dev/experiments/${id}/runs`, {})).json().runId as string;
      const online = await call("POST", `/v1/dev/experiments/${id}/runs/${r1}/sets`, {
        file: "record-turns.jsonl",
        mode: "online",
      });
      assert.equal(online.statusCode, 200, online.body);
      assert.deepEqual(online.json().splits.dev, { rows: 2, passed: 1 });
      assert.equal(asked.length, 6, "online defaults to 3 tries per row");
      assert.ok(asked.every((mode) => mode === "online"));

      const r2 = (await call("POST", `/v1/dev/experiments/${id}/runs`, {})).json().runId as string;
      await call("POST", `/v1/dev/experiments/${id}/runs/${r2}/sets`, {
        file: "record-turns.jsonl",
        mode: "online",
        tries: 1,
      });
      const detail = (await call("GET", `/v1/dev/experiments/${id}`)).json() as {
        runs: Array<{
          scored: Array<{
            tries: number;
            modelShaped: boolean;
            rows: Array<{ id: string; passes?: number }>;
          }>;
        }>;
        progress: Array<{
          tries: number;
          modelShaped: boolean;
          comparison: { line: string } | null;
        }>;
      };
      const first = detail.runs[0]!.scored[0]!;
      assert.deepEqual([first.tries, first.modelShaped], [3, true]);
      assert.deepEqual(
        first.rows.map((r) => [r.id, r.passes]),
        [
          ["t-steady", 3],
          ["t-wobbly", 2],
        ],
      );
      assert.match(detail.progress[1]!.comparison!.line, /different number of times \(3 and 1\)/);
    } finally {
      await app.close();
    }
  });
});
