/**
 * The source line under an answer's card (roadmap item 3): where its figures
 * came from and when, taken only from the evidence of the tool that produced
 * the answer, never from the model or the explanation.
 */
import { UK_LOCALE, type ScreenLocale } from "./locale";
import type { ToolEvidence } from "./types";

/** "Source: Account records · as of 4 Nov 2026, 13:47", in the installation's time (fix 8; UK by default). */
export function evidenceLabel(evidence: ToolEvidence, locale: ScreenLocale = UK_LOCALE): string {
  const when = Number.isNaN(Date.parse(evidence.asOf))
    ? null
    : new Intl.DateTimeFormat(locale.language, {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: locale.timeZone,
      }).format(new Date(evidence.asOf));
  return when ? `Source: ${evidence.source} · as of ${when}` : `Source: ${evidence.source}`;
}
