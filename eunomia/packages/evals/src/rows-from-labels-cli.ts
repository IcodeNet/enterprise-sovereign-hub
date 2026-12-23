/**
 * pnpm eval:rows-from-labels [--installation=eunomia]
 * Reads every `clients/<installation>/labels/*.labelled.jsonl` and writes
 * `clients/<installation>/datasets/from-labels.jsonl` (rows-from-labels.ts),
 * then says how many rows are active and how many wait for a person. Run
 * them with `pnpm eval:routing --dataset=<that file>`.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LabelledRow } from "@eunomia/api/dev/labels.js";
import { CLIENTS_DIR } from "@eunomia/api/shared/installation-paths.js";
import { datasetProblems } from "./dataset-rows.js";
import { rowsFromLabels } from "./rows-from-labels.js";

const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const installation = arg("installation") ?? process.env.EUNOMIA_INSTALLATION ?? "eunomia";
const root = process.env.EUNOMIA_CLIENT_FILES_DIR?.trim() || CLIENTS_DIR;
const labelsDir = join(root, installation, "labels");

let files: string[] = [];
try {
  files = (await readdir(labelsDir)).filter((file) => file.endsWith(".labelled.jsonl"));
} catch {
  console.error(`No labels for ${installation} yet (${labelsDir}).`);
  process.exit(2);
}
const labels: LabelledRow[] = [];
for (const file of files) {
  const text = await readFile(join(labelsDir, file), "utf8");
  labels.push(
    ...text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as LabelledRow),
  );
}
const rows = rowsFromLabels(labels);
const out = rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : "");
const problems = datasetProblems(out);
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
const path = join(root, installation, "datasets", "from-labels.jsonl");
await mkdir(join(root, installation, "datasets"), { recursive: true });
await writeFile(path, out, "utf8");
const active = rows.filter((row) => row.metadata.status === "active").length;
console.log(
  `${labels.length} labels on ${rows.length} turns: ${active} active rows, ${rows.length - active} drafts waiting for a person. Written to ${path}`,
);
