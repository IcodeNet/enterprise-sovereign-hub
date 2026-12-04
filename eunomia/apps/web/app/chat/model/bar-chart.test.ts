import assert from "node:assert/strict";
import test from "node:test";
import {
  BASELINE_Y,
  CHART_WIDTH,
  chartSummary,
  layoutBars,
  layoutGroups,
  type GroupedChart,
} from "./bar-chart";
import type { ToolChart } from "./types";

const chart: Extract<ToolChart, { kind: "bars" }> = {
  kind: "bars",
  measure: "Money that becomes available on each date",
  bars: [
    { label: "Today", value: 1_250_000, display: "£12,500.00" },
    { label: "2 Feb 2027", value: 6_500_000, display: "£65,000.00" },
    { label: "15 Mar 2027", value: 8_000_000, display: "£80,000.00" },
  ],
};

test("bars stand on one baseline, in proportion, inside the chart", () => {
  const bars = layoutBars(chart);
  assert.equal(bars.length, 3);
  const heights = bars.map((bar) => BASELINE_Y - bar.top);
  assert.ok(Math.abs(heights[0]! / heights[2]! - 12_500 / 80_000) < 0.001);
  assert.ok(bars.every((bar) => bar.path.startsWith(`M`) && bar.path.includes(`V${BASELINE_Y}`)));
  assert.ok(bars.every((bar) => bar.hit.x >= 0 && bar.hit.x + bar.hit.width <= CHART_WIDTH));
});

test("only the tallest bar carries its figure on the chart", () => {
  assert.deepEqual(
    layoutBars(chart).map((bar) => bar.labelled),
    [false, false, true],
  );
});

test("a small figure still shows; a zero draws no bar", () => {
  const bars = layoutBars({
    ...chart,
    bars: [
      { label: "A", value: 1, display: "£0.01" },
      { label: "B", value: 0, display: "£0.00" },
      { label: "C", value: 10_000_000, display: "£100,000.00" },
    ],
  });
  assert.ok(BASELINE_Y - bars[0]!.top >= 2);
  assert.equal(bars[1]!.path, "");
});

test("the screen-reader summary names the measure and every figure", () => {
  assert.equal(
    chartSummary(chart),
    "Money that becomes available on each date: Today £12,500.00, 2 Feb 2027 £65,000.00, 15 Mar 2027 £80,000.00.",
  );
});

const twoSeries: GroupedChart = {
  kind: "groupedBars",
  measure: "Interest each month",
  categories: ["Sept", "Oct"],
  series: [
    { name: "Your accounts", values: [55_000, 56_000], displays: ["£550.00", "£560.00"] },
    {
      name: "Same money in the best listed product",
      values: [56_000, 58_000],
      displays: ["£560.00", "£580.00"],
    },
  ],
};

test("grouped bars: one column per series in each group, series order kept, one shared scale", () => {
  const groups = layoutGroups(twoSeries);
  assert.equal(groups.length, 2);
  for (const group of groups) {
    assert.deepEqual(
      group.columns.map((c) => c.series),
      [0, 1],
    );
    // Series 1 sits left of series 2, with a gap between them.
    assert.ok(group.columns[0]!.centreX < group.columns[1]!.centreX);
    assert.ok(group.hit.x >= 0 && group.hit.x + group.hit.width <= CHART_WIDTH);
  }
  // One scale for both series: the tallest figure (£580) is the tallest column.
  const tops = groups.flatMap((g) => g.columns.map((c) => c.top));
  assert.equal(Math.min(...tops), groups[1]!.columns[1]!.top);
  assert.ok(groups.every((g) => g.columns.every((c) => c.path.includes(`V${BASELINE_Y}`))));
});

test("grouped bars: a group's tooltip and the summary name each series with its figure", () => {
  assert.equal(
    layoutGroups(twoSeries)[0]!.title,
    "Sept: Your accounts £550.00, Same money in the best listed product £560.00",
  );
  assert.equal(
    chartSummary(twoSeries),
    "Interest each month. Sept: Your accounts £550.00, Same money in the best listed product £560.00; Oct: Your accounts £560.00, Same money in the best listed product £580.00.",
  );
});
