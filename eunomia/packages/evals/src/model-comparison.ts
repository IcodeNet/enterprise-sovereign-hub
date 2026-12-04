/**
 * Same eval, several models, one table. The dataset, prompt, tools and grader
 * stay fixed so the model is the only change; a case where the models
 * disagree is worth reading first, because it shows a fix that suits one
 * model rather than one that holds in general.
 */

export interface TrialOutcome {
  model: string;
  caseId: string;
  trial: number;
  passed: boolean;
  category: string;
  reason?: string;
  reply: string;
}

export interface ModelSummary {
  model: string;
  passed: number;
  total: number;
  categories: Record<string, number>;
}

export interface CaseRow {
  caseId: string;
  /** "passed/total" per model, in the same order as the models list. */
  cells: string[];
  disagree: boolean;
}

export interface ComparisonSummary {
  modelNames: string[];
  models: ModelSummary[];
  cases: CaseRow[];
}

export function parseModelList(arg: string | undefined, fallback: string): string[] {
  const names = (arg ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  return names.length === 0 ? [fallback] : [...new Set(names)];
}

export function summariseComparison(
  modelNames: string[],
  caseIds: string[],
  outcomes: TrialOutcome[],
): ComparisonSummary {
  const models = modelNames.map((model) => {
    const mine = outcomes.filter((o) => o.model === model);
    const categories: Record<string, number> = {};
    for (const o of mine) categories[o.category] = (categories[o.category] ?? 0) + 1;
    return { model, passed: mine.filter((o) => o.passed).length, total: mine.length, categories };
  });

  const cases = caseIds.map((caseId) => {
    const rates = modelNames.map((model) => {
      const trials = outcomes.filter((o) => o.model === model && o.caseId === caseId);
      return { passed: trials.filter((o) => o.passed).length, total: trials.length };
    });
    const allPassed = rates.map((r) => r.passed === r.total);
    return {
      caseId,
      cells: rates.map((r) => `${r.passed}/${r.total}`),
      disagree: allPassed.some((p) => p !== allPassed[0]),
    };
  });

  return { modelNames, models, cases };
}

export function renderComparison(summary: ComparisonSummary): string {
  const firstWidth = Math.max(5, ...summary.cases.map((c) => c.caseId.length)) + 2;
  const widths = summary.modelNames.map((name) => Math.max(name.length, 5) + 2);
  const line = (first: string, cells: string[], note = "") =>
    `${first.padEnd(firstWidth)}${cells.map((cell, i) => cell.padEnd(widths[i])).join("")}${note}`.trimEnd();

  return [
    line("case", summary.modelNames),
    ...summary.cases.map((c) => line(c.caseId, c.cells, c.disagree ? "← models disagree" : "")),
    line(
      "total",
      summary.models.map((m) => `${m.passed}/${m.total}`),
    ),
  ].join("\n");
}

/**
 * Model name to a short digest, read from Ollama's own tag list. The digest
 * changes when a model is re-pulled under the same name, so it is what makes
 * two runs comparable later.
 */
export async function readOllamaDigests(
  openAiBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, string>> {
  const root = openAiBaseUrl.replace(/\/v1\/?$/, "");
  const response = await fetchImpl(`${root}/api/tags`);
  const body = (await response.json()) as { models: { name: string; digest: string }[] };
  return Object.fromEntries(body.models.map((m) => [m.name, m.digest.slice(0, 12)]));
}

export function missingModels(wanted: string[], digests: Record<string, string>): string[] {
  return wanted.filter((name) => !(name in digests));
}
