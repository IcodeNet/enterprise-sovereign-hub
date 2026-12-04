/**
 * Rows from labels (roadmap 15a): a person's verdict on a played turn
 * becomes a regression check, so the fix it asks for is checked on every
 * run from then on.
 *
 * - A label that names the value a full answer shows becomes a `mustShow`
 *   row, active at once: "What's the FSCS limit?" labelled partially
 *   answered, value "£120,000", must show £120,000 (any intent, unless the
 *   turn was answered fully, when its intent and tool are kept too).
 * - "Answered fully" with no value keeps that turn's intent and tool, so a
 *   good answer cannot quietly change.
 * - Anything else, and any turn whose labellers disagree, is a draft row:
 *   it is kept, never run, until a person writes what a full answer shows.
 *
 * One row per turn, whoever labelled it; the file is written whole each
 * time, sorted, so it changes only when the labels do.
 */
import type { LabelledRow } from "@eunomia/api/dev/labels.js";
import type { RoutingFiguresRow } from "./routing-figures-suite.js";

type RowFromLabel = RoutingFiguresRow & {
  metadata: RoutingFiguresRow["metadata"] & {
    provenance: {
      source: string;
      addedBy: string;
      reason: string;
      sourceRef: string;
      /** What the labelled answer ran against (model, classifier, prompt and data versions, code). */
      labelledAgainst: LabelledRow["context"];
    };
  };
};

export function rowsFromLabels(labels: LabelledRow[]): RowFromLabel[] {
  const byTurn = new Map<string, LabelledRow[]>();
  for (const label of labels) {
    const traceId = label.metadata.provenance.traceId;
    byTurn.set(traceId, [...(byTurn.get(traceId) ?? []), label]);
  }
  return [...byTurn.entries()]
    .map(([traceId, group]): RowFromLabel => {
      const first = group[0]!;
      const verdicts = [...new Set(group.map((l) => l.expected_output.verdict))];
      const values = [
        ...new Set(
          group.map((l) => l.expected_output.expectedValue).filter((v): v is string => !!v),
        ),
      ];
      const notes = group
        .map(
          (l) =>
            `${l.metadata.provenance.addedBy}: ${l.expected_output.verdict}${l.expected_output.note ? ` (${l.expected_output.note})` : ""}`,
        )
        .join("; ");
      const agreed = verdicts.length === 1 ? verdicts[0] : null;
      const keepsRoute = agreed === "answered_fully";
      const runnable = agreed !== null && (values.length > 0 || keepsRoute);
      return {
        id: `lbl-${traceId}`,
        input: { question: first.input.question, token: `demo-${first.input.customerId}` },
        expected_output: {
          ...(keepsRoute ? { intents: [first.observed.intent] } : {}),
          ...(keepsRoute
            ? { tools: first.observed.toolCalled ? [first.observed.toolCalled] : [] }
            : {}),
          ...(values.length > 0 ? { mustShow: values } : {}),
          why: agreed === null ? `Labellers disagree: ${notes}` : `From labels: ${notes}`,
        },
        metadata: {
          status: runnable ? "active" : "draft",
          category: agreed ?? "disagreement",
          provenance: {
            source: "labelled_turn",
            addedBy: [...new Set(group.map((l) => l.metadata.provenance.addedBy))].join(", "),
            reason: "A person's verdict on a played turn, made into a check (roadmap 15a).",
            sourceRef: traceId,
            labelledAgainst: first.context ?? null,
          },
        },
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}
