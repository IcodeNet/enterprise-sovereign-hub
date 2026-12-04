/**
 * Dataset rules (roadmap 8). Datasets live in git as JSONL, one case per
 * line. Every row has a status: "active" rows are run; "draft" rows are being
 * written and are not run yet; "retired" rows stay in the file, so history
 * explains itself, but are never run again. Every change is noted in
 * data/datasets/CHANGELOG.md.
 */
export const ROW_STATUSES = ["active", "draft", "retired"] as const;
export type RowStatus = (typeof ROW_STATUSES)[number];

interface DatasetRow {
  id: string;
  metadata?: { status?: string; provenance?: unknown };
}

/** The rows a run uses: active only. */
export function activeRows<T extends DatasetRow>(rows: T[]): T[] {
  return rows.filter((row) => row.metadata?.status === "active");
}

/** Problems with a dataset file's text; empty when it is valid. */
export function datasetProblems(text: string): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  text.split("\n").forEach((line, index) => {
    if (line.trim() === "") return;
    let row: DatasetRow;
    try {
      row = JSON.parse(line) as DatasetRow;
    } catch {
      problems.push(`line ${index + 1}: not JSON`);
      return;
    }
    const where = `line ${index + 1} (${row.id ?? "no id"})`;
    if (!row.id) problems.push(`${where}: no id`);
    else if (seen.has(row.id)) problems.push(`${where}: duplicate id`);
    else seen.add(row.id);
    const status = row.metadata?.status;
    if (!ROW_STATUSES.includes(status as RowStatus)) {
      problems.push(`${where}: status must be one of ${ROW_STATUSES.join(", ")}`);
    }
    if (!row.metadata?.provenance) problems.push(`${where}: no provenance`);
  });
  return problems;
}
