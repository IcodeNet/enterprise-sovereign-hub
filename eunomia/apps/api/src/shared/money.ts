/**
 * One money format everywhere (e.g. £12,500.00), so the reply and its
 * evidence rows always match. Moved unchanged from agent/eunomia-agent.ts
 * (which re-exports it) in E01 PR 6, so code that only needs the format, such
 * as the savings goal facts, does not load the whole agent.
 */
const GBP = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
  minimumFractionDigits: 2,
});

export function formatGbp(minorUnits: number): string {
  return GBP.format(minorUnits / 100);
}
