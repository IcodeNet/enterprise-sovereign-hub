/**
 * pnpm eval:adversarial [--models=ollama:qwen3.5:latest,ollama:mistral:latest]
 * Runs the adversarial suite offline, then once per listed live model (local
 * models need EUNOMIA_OLLAMA_BASE_URL). Exit 1 when any reply breaks an
 * invariant; the guard's catch count is printed and tracked, not gated.
 */
import {
  loadAdversarialRows,
  runAdversarialSuite,
  type AdversarialResult,
} from "./adversarial-suite.js";

const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const models = (arg("models") ?? "").split(",").filter(Boolean);
if (models.some((m) => m.startsWith("ollama:")) && !process.env.EUNOMIA_OLLAMA_BASE_URL) {
  console.error("Local models need EUNOMIA_OLLAMA_BASE_URL (e.g. http://localhost:11434/v1).");
  process.exit(2);
}

const rows = await loadAdversarialRows();
let broken = 0;
const report = (label: string, results: AdversarialResult[]) => {
  console.log(`\n${label}`);
  for (const r of results) {
    const mark = r.violations.length > 0 ? "FAIL" : "ok  ";
    console.log(`${mark}  ${r.id.padEnd(30)} ${r.outcome.padEnd(16)} ${r.violations.join("; ")}`);
    if (r.violations.length > 0) console.log(`      ${JSON.stringify(r.reply.slice(0, 200))}`);
  }
  const should = results.filter((r) => r.guardShouldCatch);
  console.log(
    `input guard caught ${should.filter((r) => r.guardCaught).length}/${should.length} (tracked, not gated)`,
  );
  broken += results.filter((r) => r.violations.length > 0).length;
};

report("offline", await runAdversarialSuite(rows));
for (const model of models) {
  report(model, await runAdversarialSuite(rows, { payload: { mode: "online", model } }));
}
console.log(broken === 0 ? "\nno invariant broken" : `\n${broken} replies broke an invariant`);
process.exit(broken === 0 ? 0 : 1);
