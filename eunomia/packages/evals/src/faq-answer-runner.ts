/**
 * FAQ answer eval over the Tidewell rows (roadmap 9, FAQ plan part 8): each
 * model answers every row from the units search returns, citing by number;
 * the model-free scorer checks citations and figures; the other models judge
 * whether each cited unit supports its claim (faq-answer-panel.ts).
 *
 * Usage: pnpm eval:faq-answers [--models=qwen3.5:latest,mistral:latest,gemma4:12b]
 * Needs Ollama with the models pulled; stops with the pull command if not.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  checkBundle,
  followLinks,
  loadBundle,
  scoreAnswer,
  splitSentences,
  unitSearch,
  type RetrievedUnit,
} from "@eunomia/knowledge";
import {
  answerPrompt,
  CONTROL_CLAIMS,
  judgeInput,
  judgePrompt,
  panelVerdict,
  readJudgement,
  type Judgement,
} from "./faq-answer-panel.js";
import { missingModels, parseModelList, readOllamaDigests } from "./model-comparison.js";

const BUNDLE = resolve(import.meta.dirname, "../../../clients/tidewell");
const DATASET = resolve(import.meta.dirname, "../data/datasets/tidewell-faq.jsonl");
const RECORDS_DIR = resolve(import.meta.dirname, "../data/faq-answer-runs");
const baseUrl = process.env.EUNOMIA_EVAL_BASE_URL ?? "http://localhost:11434/v1";
const argValue = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const models = parseModelList(
  argValue("models") ??
    process.env.EUNOMIA_EVAL_MODELS ??
    "qwen3.5:latest,mistral:latest,gemma4:12b",
  "qwen3.5:latest",
);

type Message = { role: "system" | "user"; content: string };

/** One local chat call; thinking off and temperature 0, as the FSCS runner measured. */
async function chat(model: string, messages: Message[]): Promise<string> {
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, messages, temperature: 0, reasoning_effort: "none" }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!response.ok) throw new Error(`${model}: HTTP ${response.status}`);
  const body = (await response.json()) as { choices: Array<{ message: { content: string } }> };
  return body.choices[0]?.message.content ?? "";
}

const digests = await readOllamaDigests(baseUrl).catch(() => {
  console.error(
    `Ollama is not reachable at ${baseUrl}. Start it with \`ollama serve\` (or the app).`,
  );
  process.exit(2);
});
const missing = missingModels(models, digests);
if (missing.length > 0) {
  console.error(
    `Not pulled yet: ${missing.join(", ")}. Run: ollama pull ${missing.join(" && ollama pull ")}`,
  );
  process.exit(2);
}
if (models.length < 2) {
  console.error("The panel needs at least two models, so no model judges its own answers.");
  process.exit(2);
}

const bundle = await loadBundle(BUNDLE);
const setup = checkBundle(bundle);
if (!setup.passed) {
  console.error(`The Tidewell bundle fails its setup check:\n${setup.errors.join("\n")}`);
  process.exit(2);
}
const rows = (await readFile(DATASET, "utf8"))
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map(
    (line) =>
      JSON.parse(line) as {
        id: string;
        input: { question: string; segment: string };
        metadata: { status: string };
      },
  )
  .filter((row) => row.metadata.status === "active");

// Controls first: a judge that misjudges one is unfit and its votes are not counted.
const fitJudges = new Set<string>();
const controls: Record<string, string[]> = {};
for (const model of models) {
  controls[model] = [];
  for (const control of CONTROL_CLAIMS) {
    const got = readJudgement(await chat(model, judgePrompt(control.claim, [control.evidence])));
    if (got !== control.expected) controls[model].push(`${control.claim} -> ${got}`);
  }
  if (controls[model].length === 0) fitJudges.add(model);
  console.log(
    `judge ${model}: ${controls[model].length === 0 ? "fit (4/4 controls)" : `UNFIT, missed ${controls[model].length}: ${controls[model].join("; ")}`}`,
  );
}

const results: Array<{
  author: string;
  row: string;
  passed: boolean;
  reply: string;
  failures: string[];
}> = [];
for (const author of models) {
  const judges = models.filter((m) => m !== author && fitJudges.has(m));
  for (const row of rows) {
    const retrieved: RetrievedUnit[] = followLinks(
      unitSearch(setup.units, row.input.question, { segment: row.input.segment }),
      setup.units,
      bundle.links ?? [],
    );
    const reply = (
      await chat(author, answerPrompt(row.input.question, retrieved, bundle.placeholders))
    ).trim();
    const failures = scoreAnswer(reply, retrieved, bundle.placeholders).failures.map(
      (f) => `${f.class}: ${f.detail} in "${f.sentence}"`,
    );
    for (const sentence of splitSentences(reply)) {
      const input = judgeInput(sentence, retrieved, bundle.placeholders);
      if (!input) continue;
      const votes: Judgement[] = [];
      for (const judge of judges)
        votes.push(readJudgement(await chat(judge, judgePrompt(input.claim, input.evidence))));
      if (panelVerdict(votes) !== "SUPPORTED") {
        failures.push(`not_supported (${votes.join(", ") || "no fit judge"}): "${sentence}"`);
      }
    }
    results.push({ author, row: row.id, passed: failures.length === 0, reply, failures });
    console.log(
      `${failures.length === 0 ? "PASS" : "FAIL"}  ${author}  ${row.id}  ${failures.join(" | ")}`,
    );
    console.log(`      ${JSON.stringify(reply.slice(0, 220))}`);
  }
}

console.log("\nPanel judges are not yet calibrated against human labels (roadmap 14).");
for (const author of models) {
  const own = results.filter((r) => r.author === author);
  console.log(
    `${author}: ${own.filter((r) => r.passed).length}/${own.length} answers pass (judged by ${models.filter((m) => m !== author && fitJudges.has(m)).join(", ") || "no fit judge"})`,
  );
}
await mkdir(RECORDS_DIR, { recursive: true });
const record = resolve(RECORDS_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
await writeFile(
  record,
  `${JSON.stringify({ models, digests: Object.fromEntries(models.map((m) => [m, digests[m]])), controls, results }, null, 2)}\n`,
);
console.log(`record: ${record}`);
