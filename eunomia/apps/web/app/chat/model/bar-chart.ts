/**
 * Layout for a tool result's bar chart (roadmap item 17). Pure numbers, no
 * React, so the geometry is tested on its own. Columns stand on one
 * baseline; only the data end (the top) is rounded, 4px, the way the chart
 * guidance asks, so the baseline still reads as zero.
 */
import type { ToolChart } from "./types";

export const CHART_WIDTH = 320;
export const CHART_HEIGHT = 150;
/** Room under the baseline for each bar's label, and above the tallest bar for its figure. */
const LABEL_BAND = 22;
const VALUE_BAND = 18;
const MAX_BAR_WIDTH = 40;
const CORNER = 4;

export interface BarShape {
  label: string;
  display: string;
  /** Centre of the column, for its labels. */
  centreX: number;
  /** Top of the column. */
  top: number;
  /** The column's outline: square at the baseline, rounded at the top. */
  path: string;
  /** A hit target the full height of the plot, wider than the mark, for the tooltip. */
  hit: { x: number; width: number };
  /** Only the tallest bar carries its figure on the chart; every figure is in the table. */
  labelled: boolean;
}

export const BASELINE_Y = CHART_HEIGHT - LABEL_BAND;

export type SingleSeriesChart = Extract<ToolChart, { kind: "bars" }>;
export type GroupedChart = Extract<ToolChart, { kind: "groupedBars" }>;

/** A column standing on the baseline: square at the bottom, rounded (4px) at its data end. */
function columnPath(x: number, width: number, height: number): string {
  if (height <= 0) return "";
  const top = BASELINE_Y - height;
  const r = Math.min(CORNER, height, width / 2);
  return [
    `M${x},${BASELINE_Y}`,
    `V${top + r}`,
    `Q${x},${top} ${x + r},${top}`,
    `H${x + width - r}`,
    `Q${x + width},${top} ${x + width},${top + r}`,
    `V${BASELINE_Y}`,
    "Z",
  ].join(" ");
}

/** A non-zero figure always shows at least a sliver, so "small" never reads as "none". */
function columnHeight(value: number, max: number): number {
  const plotHeight = BASELINE_Y - VALUE_BAND;
  const raw = max > 0 ? (value / max) * plotHeight : 0;
  return value > 0 ? Math.max(2, raw) : 0;
}

export function layoutBars(chart: SingleSeriesChart): BarShape[] {
  const count = chart.bars.length;
  if (count === 0) return [];
  const max = Math.max(...chart.bars.map((bar) => bar.value));
  const slot = CHART_WIDTH / count;
  const width = Math.min(MAX_BAR_WIDTH, slot * 0.6);
  const tallest = chart.bars.findIndex((bar) => bar.value === max);

  return chart.bars.map((bar, index) => {
    const height = columnHeight(bar.value, max);
    const centreX = slot * index + slot / 2;
    return {
      label: bar.label,
      display: bar.display,
      centreX,
      top: BASELINE_Y - height,
      path: columnPath(centreX - width / 2, width, height),
      hit: { x: slot * index, width: slot },
      labelled: index === tallest && max > 0,
    };
  });
}

export interface GroupShape {
  label: string;
  centreX: number;
  hit: { x: number; width: number };
  /** One column per series, in series order (series 1 left), with a 2px gap between them. */
  columns: Array<{ series: number; path: string; top: number; centreX: number; display: string }>;
  /** What the group's tooltip reads: each series' name and figure. */
  title: string;
}

const COLUMN_GAP = 2;

/** Groups of side-by-side columns on one shared scale (one axis, never two). */
export function layoutGroups(chart: GroupedChart): GroupShape[] {
  const count = chart.categories.length;
  if (count === 0 || chart.series.length === 0) return [];
  const max = Math.max(...chart.series.flatMap((series) => series.values));
  const slot = CHART_WIDTH / count;
  const seriesCount = chart.series.length;
  const width = Math.min(
    MAX_BAR_WIDTH / 2,
    (slot * 0.7 - COLUMN_GAP * (seriesCount - 1)) / seriesCount,
  );
  const groupWidth = width * seriesCount + COLUMN_GAP * (seriesCount - 1);

  return chart.categories.map((label, index) => {
    const centreX = slot * index + slot / 2;
    const left = centreX - groupWidth / 2;
    const columns = chart.series.map((series, s) => {
      const height = columnHeight(series.values[index] ?? 0, max);
      const x = left + s * (width + COLUMN_GAP);
      return {
        series: s,
        path: columnPath(x, width, height),
        top: BASELINE_Y - height,
        centreX: x + width / 2,
        display: series.displays[index] ?? "",
      };
    });
    return {
      label,
      centreX,
      hit: { x: slot * index, width: slot },
      columns,
      title: `${label}: ${chart.series.map((series) => `${series.name} ${series.displays[index] ?? ""}`).join(", ")}`,
    };
  });
}

/** What a screen reader hears for the picture: the measure and every figure. */
export function chartSummary(chart: ToolChart): string {
  if (chart.kind === "bars") {
    const parts = chart.bars.map((bar) => `${bar.label} ${bar.display}`);
    return `${chart.measure}: ${parts.join(", ")}.`;
  }
  const parts = chart.categories.map(
    (category, index) =>
      `${category}: ${chart.series.map((series) => `${series.name} ${series.displays[index] ?? ""}`).join(", ")}`,
  );
  return `${chart.measure}. ${parts.join("; ")}.`;
}
