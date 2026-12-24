/**
 * Mirrors one experiment's scored runs to Langfuse as datasets and
 * experiments (docs/scenario-player-loop.md, step 12):
 *
 *   pnpm mirror:experiment -- --installation=brookfield --experiment=<id> [--dry-run]
 *
 * Needs LANGFUSE_HOST, LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY (not with
 * --dry-run, which only prints what would be sent). The files in git stay
 * the source of truth; held-out rows are never sent.
 */
import { CLIENTS_DIR } from "../shared/installation-paths.js";
import { ExperimentFileStore } from "../dev/experiments.js";
import { mirrorPlan, sendMirror } from "../dev/langfuse-mirror.js";
import { loadScoredSets } from "../scoring/scored-sets.js";

const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const installation = arg("installation") ?? "brookfield";
const experimentId = arg("experiment");
const dryRun = process.argv.includes("--dry-run");
if (!experimentId) {
  console.error(
    "Name the experiment: --experiment=<id> (clients/<installation>/experiments/<id>).",
  );
  process.exit(1);
}
// Experiments where the stores keep them (EUNOMIA_CLIENT_FILES_DIR moves them); datasets from the repository.
const store = new ExperimentFileStore();
const experiment = await store.get(installation, experimentId);
if (!experiment) {
  console.error(`No experiment ${experimentId} for ${installation}.`);
  process.exit(1);
}
const plan = mirrorPlan(
  experiment,
  await store.runs(installation, experimentId),
  await loadScoredSets(CLIENTS_DIR, installation),
  installation,
);
for (const e of plan.experiments) {
  const held = e.metadata.heldOut as { rows: number; passed: number };
  console.log(
    `${e.name}: ${e.items.filter((i) => i.passed).length} of ${e.items.length} dev and regression rows pass; held-out ${held.passed} of ${held.rows} (counted, not sent)`,
  );
}
if (dryRun) process.exit(0);
const {
  LANGFUSE_HOST: host,
  LANGFUSE_PUBLIC_KEY: publicKey,
  LANGFUSE_SECRET_KEY: secretKey,
} = process.env;
if (!host || !publicKey || !secretKey) {
  console.error(
    "Set LANGFUSE_HOST, LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY, or use --dry-run.",
  );
  process.exit(1);
}
const sent = await sendMirror(plan, { host, publicKey, secretKey });
console.log(
  `Mirrored to ${host}: ${sent.datasets} dataset(s), ${sent.items} item(s), ${sent.experiments} experiment(s), ${sent.scores} score(s).`,
);
