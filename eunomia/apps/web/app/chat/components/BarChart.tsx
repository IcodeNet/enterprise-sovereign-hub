import styles from "../page.module.css";
import {
  BASELINE_Y,
  CHART_HEIGHT,
  CHART_WIDTH,
  chartSummary,
  layoutBars,
  layoutGroups,
  type GroupedChart,
  type SingleSeriesChart,
} from "../model/bar-chart";
import type { ToolChart } from "../model/types";

/** Series colour by position in the series list (fixed order, never by rank): blue, then orange. */
const SERIES_CLASS = [styles.barChartMark, styles.barChartMarkAlt];

/**
 * A tool result's chart. One series needs no legend (the card's title names
 * it); two series get a legend above the plot. Hovering or focusing a bar or
 * a group shows its figures, and the chart reads out every figure to a
 * screen reader.
 */
export function BarChart({ chart }: { chart: ToolChart }) {
  return (
    <figure className={styles.barChart}>
      {chart.kind === "groupedBars" ? <Legend chart={chart} /> : null}
      <svg
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        role="img"
        aria-label={chartSummary(chart)}
        className={styles.barChartSvg}
      >
        <line
          x1={0}
          x2={CHART_WIDTH}
          y1={BASELINE_Y}
          y2={BASELINE_Y}
          className={styles.barChartBaseline}
        />
        {chart.kind === "bars" ? <SingleBars chart={chart} /> : <GroupedBars chart={chart} />}
      </svg>
      <figcaption className={styles.barChartCaption}>{chart.measure}</figcaption>
    </figure>
  );
}

function Legend({ chart }: { chart: GroupedChart }) {
  return (
    <ul className={styles.barChartLegend}>
      {chart.series.map((series, index) => (
        <li key={series.name}>
          <span className={`${styles.barChartSwatch} ${SERIES_CLASS[index] ?? ""}`} aria-hidden />
          {series.name}
        </li>
      ))}
    </ul>
  );
}

function SingleBars({ chart }: { chart: SingleSeriesChart }) {
  return layoutBars(chart).map((bar) => (
    <g
      key={bar.label}
      className={`${styles.barChartBar} ${bar.labelled ? styles.barChartBarLabelled : ""}`}
      tabIndex={0}
      aria-label={`${bar.label}: ${bar.display}`}
    >
      <title>{`${bar.label}: ${bar.display}`}</title>
      <rect
        x={bar.hit.x}
        y={0}
        width={bar.hit.width}
        height={BASELINE_Y}
        className={styles.barChartHit}
      />
      {bar.path ? <path d={bar.path} className={styles.barChartMark} /> : null}
      <text x={bar.centreX} y={bar.top - 6} className={styles.barChartValue}>
        {bar.display}
      </text>
      <text x={bar.centreX} y={BASELINE_Y + 15} className={styles.barChartLabel}>
        {bar.label}
      </text>
    </g>
  ));
}

function GroupedBars({ chart }: { chart: GroupedChart }) {
  return layoutGroups(chart).map((group) => (
    <g key={group.label} className={styles.barChartBar} tabIndex={0} aria-label={group.title}>
      <title>{group.title}</title>
      <rect
        x={group.hit.x}
        y={0}
        width={group.hit.width}
        height={BASELINE_Y}
        className={styles.barChartHit}
      />
      {group.columns.map((column) =>
        column.path ? (
          <path key={column.series} d={column.path} className={SERIES_CLASS[column.series]} />
        ) : null,
      )}
      <text x={group.centreX} y={BASELINE_Y + 15} className={styles.barChartLabel}>
        {group.label}
      </text>
    </g>
  ));
}
