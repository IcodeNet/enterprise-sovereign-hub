/**
 * pnpm eval:routing [--models=ollama:qwen3.5:latest,gpt-4o-mini] [--failures] [--dataset=<file>]
 * Scores the routing and figures dataset offline, then once per listed live
 * model (local models need EUNOMIA_OLLAMA_BASE_URL): how many questions were
 * routed right, called the right tool, and showed the right figures.
 * --failures prints each failing row and why. Exit 1 when any reply breaks
 * an invariant (a rate not in the data, an internal id, a server error); the
 * pass rate is tracked, not gated: offline it is pinned in the test.
 * --dataset runs another file of rows in the same shape, such as an
 * installation's rows made from its labels (pnpm eval:rows-from-labels).
 */
import {
  loadRoutingFiguresRows,
  runRoutingFiguresSuite,
  summariseRoutingFigures,
  type RoutingFiguresResult,
} from "./routing-figures-suite.js";

const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const models = (arg("models") ?? "").split(",").filter(Boolean);
const showFailures = process.argv.includes("--failures");
if (models.some((m) => m.startsWith("ollama:")) && !process.env.EUNOMIA_OLLAMA_BASE_URL) {
  console.error("Local models need EUNOMIA_OLLAMA_BASE_URL (e.g. http://localhost:11434/v1).");
  process.exit(2);
}

const dataset = arg("dataset");
const rows = await loadRoutingFiguresRows(...(dataset ? [dataset] : []));
let broken = 0;
const report = (label: string, results: RoutingFiguresResult[]) => {
  const s = summariseRoutingFigures(results);
  console.log(
    `${label.padEnd(28)} passed ${s.passed}/${s.rows}  routed ${s.routed}/${s.rows}  ` +
      `tool ${s.toolOk}/${s.rows}  figures ${s.figuresOk}/${s.figureRows}  partial ${s.valueMissing}  ` +
      `invariants broken ${s.violations}`,
  );
  if (showFailures) {
    for (const r of results.filter((x) => x.problems.length > 0)) {
      console.log(`  ${r.id} ${r.category.padEnd(12)} ${r.question}`);
      console.log(`         ${r.problems.join("; ")}`);
    }
  }
  broken += s.violations;
};

report("offline", await runRoutingFiguresSuite(rows));
for (const model of models) {
  /**
   * This suite measures routing, so the model under test classifies too, not
   * only composes: local models stay off the classifier ladder unless listed
   * (classifierLadder), and without this a "live" run scored the rule
   * classifier again (first run, 2026-11-06: identical to offline, row for row).
   */
  process.env.EUNOMIA_CLASSIFIER_LADDER = model;
  if (model.startsWith("ollama:")) {
    const listed = (process.env.EUNOMIA_OLLAMA_MODELS ?? "").split(",").filter(Boolean);
    process.env.EUNOMIA_OLLAMA_MODELS = [
      ...new Set([...listed, model.slice("ollama:".length)]),
    ].join(",");
  }
  report(model, await runRoutingFiguresSuite(rows, { payload: { mode: "online", model } }));
}
process.exit(broken === 0 ? 0 : 1);
