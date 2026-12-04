/**
 * pnpm eval:promote-turn --trace=<trace id> --verdict=wrong_figure --note="..." [--reviewer=name]
 * Reads the turn from Eunomia's conversation store (EUNOMIA_CONVERSATION_STORE_PATH,
 * default apps/api/data/conversations.json) and appends a draft row to
 * data/datasets/live-turns.jsonl. Refuses a trace already promoted, an unknown
 * trace and a verdict that is not a wrong answer. Note it in the dataset CHANGELOG.
 */
import { appendFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Conversation } from "@eunomia/api/conversation/store.js";
import { liveTurnRow, PROMOTABLE_VERDICTS, type PromotableVerdict } from "./live-turn-row.js";

const DATASET =
  process.env.EUNOMIA_LIVE_TURNS_DATASET ??
  resolve(import.meta.dirname, "../data/datasets/live-turns.jsonl");
const STORE =
  process.env.EUNOMIA_CONVERSATION_STORE_PATH ??
  resolve(import.meta.dirname, "../../../apps/api/data/conversations.json");
const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

const fail = (message: string): never => {
  console.error(message);
  process.exit(2);
};

const traceId = arg("trace") ?? fail("--trace=<trace id> is required");
const verdict = arg("verdict") ?? "";
if (!(PROMOTABLE_VERDICTS as readonly string[]).includes(verdict)) {
  fail(
    `--verdict must be one of ${PROMOTABLE_VERDICTS.join(", ")} (a correct answer is not promoted)`,
  );
}
const note = arg("note") ?? fail("--note is required: what was wrong, in a sentence");

// The store writes { records: [...] } (shared/write-json-records-file.ts).
const stored = JSON.parse(await readFile(STORE, "utf8").catch(() => '{"records":[]}')) as {
  records: Conversation[];
};
const conversations = stored.records;
const found = conversations
  .flatMap((c) => c.turns.map((turn) => ({ turn, customerId: c.customerId })))
  .find((t) => t.turn.traceId === traceId);
if (!found) fail(`No turn with trace ${traceId} in ${STORE}`);

const existing = await readFile(DATASET, "utf8").catch(() => "");
if (existing.includes(`"traceId":"${traceId}"`))
  fail(`Trace ${traceId} is already in live-turns.jsonl`);

const row = liveTurnRow({
  turn: found!.turn,
  customerId: found!.customerId,
  verdict: verdict as PromotableVerdict,
  note,
  reviewer: arg("reviewer") ?? process.env.USER ?? "reviewer",
});
await appendFile(DATASET, `${JSON.stringify(row)}\n`, "utf8");
console.log(
  `Added draft row ${row.id}. Fill expected_output.mustContain, then set status to active.`,
);
