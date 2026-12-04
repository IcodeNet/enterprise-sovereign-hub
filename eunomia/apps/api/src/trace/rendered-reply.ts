/**
 * What the customer saw for a turn, as one Markdown message for the trace
 * (owner ask 2026-11-04): the reply, then the card under it (its rows, its
 * side-by-side table, its chart's figures), the consent card, and the
 * suggested questions, in the order the page shows them. An audit can then
 * answer "what was this customer shown?" from the trace alone. The chart is
 * written out as its figures, since a picture cannot be logged as text.
 * Developer-only parts (the explanation, model notices) are not included:
 * a customer never sees them.
 *
 * Known gap: the web app drops a suggested question the customer already
 * asked in the conversation, and adds its own "Try a question" row; the API
 * keeps no history yet (roadmap item 11), so the questions listed here are
 * the ones the API sent, which can be one or two more than were shown.
 */
import type { ConsentRequest } from "../agent/consent.js";
import type { ToolChart, ToolTable } from "../agent/eunomia-agent.js";
import type { WriteCard } from "../writes/service.js";

export interface SeenResponse {
  reply: string;
  toolResult: {
    title: string;
    rows: Array<{ label: string; value: string }>;
    table?: ToolTable;
    chart?: ToolChart;
    evidence?: { source: string; asOf: string; notes: string[] };
  } | null;
  hints: unknown[];
  consentRequest?: ConsentRequest;
  writeRequest?: WriteCard;
}

/** A Markdown table cell: a pipe would end the cell early. */
const cell = (text: string) => text.replaceAll("|", "\\|");

function chartLines(chart: ToolChart): string[] {
  if (chart.kind === "bars") {
    return [
      `Chart: ${chart.measure}`,
      ...chart.bars.map((bar) => `- ${bar.label}: ${bar.display}`),
    ];
  }
  return [
    `Chart: ${chart.measure}`,
    `| Month | ${chart.series.map((series) => cell(series.name)).join(" | ")} |`,
    `| --- | ${chart.series.map(() => "---").join(" | ")} |`,
    ...chart.categories.map(
      (category, index) =>
        `| ${cell(category)} | ${chart.series.map((series) => cell(series.displays[index] ?? "")).join(" | ")} |`,
    ),
  ];
}

function hintPrompts(hints: unknown[]): string[] {
  return hints.flatMap((hint) => {
    const prompt = (hint as { prompt?: unknown })?.prompt;
    return typeof prompt === "string" ? [prompt] : [];
  });
}

export function renderSeenReply(response: SeenResponse): string {
  const parts: string[] = [response.reply];
  const card = response.toolResult;
  if (card) {
    const lines = [`**${card.title}**`];
    if (card.chart) lines.push("", ...chartLines(card.chart));
    if (card.table) {
      // The page shows the table in place of the rows, so the trace does too.
      lines.push(
        "",
        `| Type | ${card.table.columns.map(cell).join(" | ")} |`,
        `| --- | ${card.table.columns.map(() => "---").join(" | ")} |`,
        ...card.table.rows.map(
          (row) => `| ${cell(row.label)} | ${row.cells.map(cell).join(" | ")} |`,
        ),
      );
    } else {
      lines.push(...card.rows.map((row) => `- ${row.label}: ${row.value}`));
    }
    if (card.evidence) {
      // The source line the card shows (roadmap item 3); the exact time, for an audit.
      lines.push(
        "",
        `Source: ${card.evidence.source} · as of ${card.evidence.asOf}`,
        ...card.evidence.notes,
      );
    }
    parts.push(lines.join("\n"));
  }
  if (response.consentRequest) {
    parts.push(
      [
        "**Consent card**",
        response.consentRequest.statement,
        `Risk profiles offered: ${response.consentRequest.riskProfiles.join(", ")}`,
      ].join("\n"),
    );
  }
  if (response.writeRequest) {
    const write = response.writeRequest;
    parts.push(
      [
        `**${write.title}** (card: nothing sent until the customer presses "${write.confirmLabel}")`,
        ...write.options.map((option) => `- ${option.account}: ${option.line}`),
        ...(write.warning ? [write.warning] : []),
      ].join("\n"),
    );
  }
  const prompts = hintPrompts(response.hints);
  if (prompts.length > 0) {
    parts.push(["Suggested questions:", ...prompts.map((prompt) => `- ${prompt}`)].join("\n"));
  }
  return parts.join("\n\n");
}
