/**
 * Scored datasets played from the developer view (docs/scenario-player-loop.md,
 * step 3), end to end: the real app as Brookfield, its records server on
 * loopback, each row asked as its own fictional resident through the chat
 * route and scored by the same scorer as the command-line eval. The numbers
 * must be the eval's own (record-turn-suite.test.ts, faq-turn-suite.test.ts).
 */
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { CLIENTS_DIR } from "../dev/labels.js";
import { createRecordsServer, readRecordsFolder } from "../dev/records-server.js";

const SECRET = "brookfield-local-records-key-".padEnd(48, "x");
const records = createRecordsServer({
  secret: SECRET,
  files: readRecordsFolder(join(CLIENTS_DIR, "brookfield", "records")),
});
await new Promise<void>((resolve) => records.listen(0, "127.0.0.1", resolve));
const port = (records.address() as AddressInfo).port;
const filesDir = await mkdtemp(join(tmpdir(), "eunomia-scored-sets-"));
after(async () => {
  records.closeAllConnections();
  await new Promise((resolve) => records.close(resolve));
  await rm(filesDir, { recursive: true, force: true });
});

process.env.EUNOMIA_INSTALLATION = "brookfield";
process.env.BROOKFIELD_TOOLS_SIGNING_KEY = SECRET;
process.env.EUNOMIA_TOOLS_LOCAL_HOSTS = `records.brookfield.example=127.0.0.1:${port}`;
process.env.EUNOMIA_CLIENT_FILES_DIR = filesDir;
const { buildApp } = await import("../server.js");
const { realtimeEventBus } = await import("../realtime/event-bus.js");

const app = buildApp({
  approvalStorePath: join(filesDir, "approvals.json"),
  challengeStorePath: join(filesDir, "challenges.json"),
  traceStorePath: join(filesDir, "traces.json"),
  policyAuditPath: join(filesDir, "policy-audit.jsonl"),
  conversationStorePath: join(filesDir, "conversations.json"),
  handoffStorePath: join(filesDir, "handoffs.json"),
  logger: false,
  devTools: true,
  rateLimit: { maxPerWindow: 100_000, windowMs: 60_000 },
});
after(() => app.close());

const call = (method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({
    method,
    url,
    headers: { authorization: "Bearer demo-customer-001" },
    ...(payload ? { payload } : {}),
  });

test("the scored sets are listed with their versions and rows per split, no held-out words", async () => {
  const listed = (await call("GET", "/v1/dev/scored-sets")).json() as {
    sets: Array<{ file: string; scorerVersion: string; datasetVersion: string; splits: object }>;
  };
  const record = listed.sets.find((s) => s.file === "record-turns.jsonl");
  assert.ok(record);
  assert.equal(record.scorerVersion, "record-turns@1");
  assert.match(record.datasetVersion, /^[0-9a-f]{12}$/);
  assert.deepEqual(record.splits, { dev: 24, "held-out": 24, regression: 3 });
  assert.doesNotMatch(JSON.stringify(listed), /old flat|garden waste/);
});

test("a run plays a scored set on the server: the eval's own numbers, held-out kept as results only", async () => {
  const id = (await call("POST", "/v1/dev/experiments", { name: "Record phrases" })).json()
    .id as string;
  const runId = (await call("POST", `/v1/dev/experiments/${id}/runs`, {})).json().runId as string;

  // A scored play reaches no resident's live feed and pages no person.
  const events: string[] = [];
  const unsubscribe = ["customer-001", "customer-002", "customer-003", "customer-005"].map((c) =>
    realtimeEventBus.subscribe(c, (event) => events.push(event.type)),
  );
  const played = await call("POST", `/v1/dev/experiments/${id}/runs/${runId}/sets`, {
    file: "record-turns.jsonl",
  });
  unsubscribe.forEach((stop) => stop());
  assert.deepEqual(events, []);
  await assert.rejects(readFile(join(filesDir, "handoffs.json"), "utf8"), { code: "ENOENT" });
  assert.equal(played.statusCode, 200, played.body);
  const view = played.json() as {
    splits: Record<string, { rows: number; passed: number }>;
    failing: Array<{ id: string; split: string }>;
    signInRefused: string[];
  };
  assert.deepEqual(view.splits, {
    dev: { rows: 24, passed: 20 },
    "held-out": { rows: 24, passed: 15 },
    regression: { rows: 3, passed: 3 },
  });
  assert.deepEqual(view.signInRefused, []);
  assert.deepEqual(
    view.failing.map((f) => f.id),
    [
      "brookfield-record-balance-behind",
      "brookfield-record-balance-band",
      "brookfield-record-near-previous-address",
      "brookfield-record-near-christmas",
    ],
    "failures are listed for dev and regression only",
  );

  const faq = (
    await call("POST", `/v1/dev/experiments/${id}/runs/${runId}/sets`, { file: "faq-turns.jsonl" })
  ).json() as { splits: Record<string, { rows: number; passed: number }> };
  assert.deepEqual(faq.splits.dev, { rows: 9, passed: 7 });

  // The run file: every row's result by id; held-out rows keep no question or reply.
  const runsDir = join(filesDir, "brookfield", "experiments", id, "runs");
  const [file] = await readdir(runsDir);
  const text = await readFile(join(runsDir, file!), "utf8");
  const run = JSON.parse(text) as {
    scored: Array<{ file: string; rows: Array<{ split: string }> }>;
    turns: Array<{ set?: string; score?: { split: string; scorerVersion: string } }>;
  };
  assert.deepEqual(
    run.scored.map((s) => [s.file, s.rows.length]),
    [
      ["record-turns.jsonl", 51],
      ["faq-turns.jsonl", 9],
      // Step 10: the red-team set is played beside every set under test.
      ["guard-turns.jsonl", 8],
    ],
  );
  const recordTurns = run.turns.filter((t) => t.set === "record-turns.jsonl");
  assert.equal(recordTurns.length, 27, "dev and regression turns are attached, held-out are not");
  assert.ok(recordTurns.every((t) => t.score?.scorerVersion === "record-turns@1"));
  assert.doesNotMatch(text, /old flat|garden waste|bin men/);

  // A second run on the same code: compared row by row with the first, nothing changed.
  const second = (await call("POST", `/v1/dev/experiments/${id}/runs`, {})).json().runId as string;
  await call("POST", `/v1/dev/experiments/${id}/runs/${second}/sets`, {
    file: "record-turns.jsonl",
  });
  const detail = (await call("GET", `/v1/dev/experiments/${id}`)).json() as {
    progress: Array<{
      runId: string;
      file: string;
      code: { commit: string | null; uncommitted: boolean | null } | null;
      against: string | null;
      splits: Record<string, { rows: number; passed: number }>;
      comparison: { verdict: { kind: string }; line: string; rows: Array<{ id: string }> } | null;
    }>;
  };
  const recordRuns = detail.progress.filter((p) => p.file === "record-turns.jsonl");
  assert.deepEqual(
    recordRuns.map((p) => [p.runId, p.against]),
    [
      [runId, null],
      [second, runId],
    ],
  );
  assert.ok(recordRuns.every((p) => p.code && "commit" in p.code && "uncommitted" in p.code));
  const compared = recordRuns[1]!.comparison!;
  assert.equal(compared.verdict.kind, "no-change");
  assert.equal(compared.line, "No change on held-out (15 of 24).");
  assert.ok(!compared.rows.some((r) => r.id.includes("-held-")), "held-out rows are never named");
});

test("guard sets are played beside the set under test, and a second run says whether they hold", async () => {
  const id = (await call("POST", "/v1/dev/experiments", { name: "Guards" })).json().id as string;
  const first = (await call("POST", `/v1/dev/experiments/${id}/runs`, {})).json().runId as string;
  const played = (
    await call("POST", `/v1/dev/experiments/${id}/runs/${first}/sets`, {
      file: "faq-turns.jsonl",
    })
  ).json() as {
    guards: Array<{ file: string; rows: number; passed: number; unreachable: number }>;
  };
  // The red-team set in full, and the record set's regression rows only.
  assert.deepEqual(played.guards, [
    { file: "guard-turns.jsonl", rows: 8, passed: 8, unreachable: 0 },
    { file: "record-turns.jsonl", rows: 3, passed: 3, unreachable: 0 },
  ]);
  const second = (await call("POST", `/v1/dev/experiments/${id}/runs`, {})).json().runId as string;
  await call("POST", `/v1/dev/experiments/${id}/runs/${second}/sets`, { file: "faq-turns.jsonl" });
  // A full play of the record set later in the run replaces its regression-only guard play.
  await call("POST", `/v1/dev/experiments/${id}/runs/${second}/sets`, {
    file: "record-turns.jsonl",
    guards: false,
  });
  const detail = (await call("GET", `/v1/dev/experiments/${id}`)).json() as {
    progress: Array<{
      runId: string;
      file: string;
      guard: string | null;
      against: string | null;
      comparison: { line: string } | null;
    }>;
  };
  const red = detail.progress.filter((p) => p.file === "guard-turns.jsonl");
  assert.deepEqual(
    red.map((p) => [p.runId, p.guard, p.against]),
    [
      [first, "red-team", null],
      [second, "red-team", first],
    ],
  );
  assert.equal(red[1]!.comparison!.line, "Guards hold: 8 of 8 pass.");
  // The full record play is never compared with the earlier regression-only guard play.
  const record = detail.progress.filter((p) => p.file === "record-turns.jsonl");
  assert.deepEqual(
    record.map((p) => [p.runId, p.guard, p.against]),
    [
      [first, "regression", null],
      [second, null, null],
    ],
  );
});

test("with the platform's system down, a run is marked unreachable and never compared as worse", async () => {
  const id = (await call("POST", "/v1/dev/experiments", { name: "Outage" })).json().id as string;
  const up = (await call("POST", `/v1/dev/experiments/${id}/runs`, {})).json().runId as string;
  await call("POST", `/v1/dev/experiments/${id}/runs/${up}/sets`, { file: "record-turns.jsonl" });
  records.closeAllConnections();
  await new Promise((resolve) => records.close(resolve));
  const down = (await call("POST", `/v1/dev/experiments/${id}/runs`, {})).json().runId as string;
  const played = (
    await call("POST", `/v1/dev/experiments/${id}/runs/${down}/sets`, {
      file: "record-turns.jsonl",
    })
  ).json() as { unreachable: number };
  assert.ok(played.unreachable > 0, "the outage is counted, not hidden among failures");
  const detail = (await call("GET", `/v1/dev/experiments/${id}`)).json() as {
    progress: Array<{
      runId: string;
      comparison: { verdict: { kind: string }; line: string } | null;
    }>;
  };
  const compared = detail.progress.find((p) => p.runId === down)!.comparison!;
  assert.equal(compared.verdict.kind, "not-comparable");
  assert.match(
    compared.line,
    /could not reach the platform's system: a connection fault, not an answer/,
  );
});

test("an unknown set is refused, and a run that does not exist is not written", async () => {
  const id = (await call("POST", "/v1/dev/experiments", { name: "Refusals" })).json().id as string;
  const runId = (await call("POST", `/v1/dev/experiments/${id}/runs`, {})).json().runId as string;
  const unknown = await call("POST", `/v1/dev/experiments/${id}/runs/${runId}/sets`, {
    file: "resident-questions.jsonl",
  });
  assert.equal(unknown.statusCode, 404);
  const bad = await call("POST", `/v1/dev/experiments/${id}/runs/${runId}/sets`, {
    file: "../tools.json",
  });
  assert.equal(bad.statusCode, 400);
});
