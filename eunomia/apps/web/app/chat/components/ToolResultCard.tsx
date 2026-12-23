import styles from "../page.module.css";
import type { ScreenLocale } from "../model/locale";
import type { ToolResult } from "../model/types";
import { evidenceLabel } from "../model/evidence-label";
import { rowKey } from "../model/row-keys";
import { BarChart } from "./BarChart";

/**
 * A tool's answer card under a reply: its title, its chart if it has one, its
 * facts as a table or as a list of rows, and where the figures came from. It
 * uses no hooks, so its test (ToolResultCard.test.ts) can draw it outside the
 * chat and check every row's React key.
 */
export function ToolResultCard({
  toolResult,
  locale,
  devTools,
}: {
  toolResult: ToolResult;
  locale: ScreenLocale;
  /** Developer tools on: the source line shows the data version on hover. */
  devTools: boolean;
}) {
  return (
    <section className={styles.toolResultCard} aria-label={toolResult.title}>
      <h3 className={styles.toolResultTitle}>{toolResult.title}</h3>
      {toolResult.chart ? <BarChart chart={toolResult.chart} /> : null}
      {toolResult.table ? (
        // Side by side in place of the list: the same facts, every figure also in the evidence rows.
        <table className={styles.toolResultTable}>
          <thead>
            <tr>
              <th scope="col">Type</th>
              {toolResult.table.columns.map((column) => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {toolResult.table.rows.map((row, rowIndex) => (
              // Labels can repeat, so the position makes each key unique.
              <tr key={rowKey(rowIndex, row.label)}>
                <th scope="row">{row.label}</th>
                {row.cells.map((cell, index) => (
                  <td key={index}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <dl className={styles.toolResultRows}>
          {toolResult.rows.map((row, rowIndex) => (
            // Labels repeat on purpose (one "Can" row per thing the assistant can do),
            // so the position makes each key unique.
            <div key={rowKey(rowIndex, row.label)} className={styles.toolResultRow}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {toolResult.evidence ? (
        // Roadmap item 3: the source comes only from the tool that produced these figures.
        <footer className={styles.toolResultSource} data-testid="evidence-source">
          <p title={devTools ? `Data version ${toolResult.evidence.version}` : undefined}>
            {evidenceLabel(toolResult.evidence, locale)}
          </p>
          {toolResult.evidence.notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </footer>
      ) : null}
    </section>
  );
}
