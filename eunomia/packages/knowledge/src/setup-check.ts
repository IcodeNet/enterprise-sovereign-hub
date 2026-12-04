/**
 * The client bundle setup check (roadmap 9, FAQ plan part 4). A client's
 * FAQ goes live only when this passes: it fails closed on anything that would
 * make an answer wrong or unfindable, and lists what a person should review.
 *
 * Errors (block): no units at all, or a document none could be read from
 * (found 2026-11-08: an empty corpus passed and answered every question with
 * "no answer"); a reader problem (no answer, no description, ...); a
 * placeholder the instance does not define; a unit over the size limit (a
 * unit is answered whole, so an oversized one is noise); a link to a unit
 * that does not exist; an unresolved conflict (the same question, same
 * customer type, different answers).
 * Warnings (review): the same question across customer types; hub terms
 * (a term in many units: following every mention would be noise).
 */
import { parseDocument, type FaqUnit } from "./parse.js";

export const MAX_UNIT_CHARS = 1_500;
/** A term mentioned in this many units or more is a hub: followed only when asked about. */
export const HUB_TERM_MIN_UNITS = 3;

export interface BundleLink {
  from: string;
  to: string;
  type: "uses_term" | "depends_on" | "same_as" | "conflicts_with" | "contrasts_with";
  /** A conflicts_with link the client has resolved (the right answer chosen). */
  resolved?: boolean;
  /** Why the link exists, as the reviewer wrote it. */
  reason?: string;
}

export interface BundleInput {
  placeholders: Record<string, string>;
  documents: Array<{ id: string; text: string }>;
  links?: BundleLink[];
  /** Terms the client defines (e.g. "holding account"), checked for hub use. */
  terms?: string[];
}

export interface SetupReport {
  passed: boolean;
  errors: string[];
  warnings: string[];
  units: FaqUnit[];
}

const normalise = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

export function checkBundle(input: BundleInput): SetupReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const units: FaqUnit[] = [];
  for (const document of input.documents) {
    const parsed = parseDocument(document.id, document.text);
    errors.push(...parsed.problems);
    if (parsed.units.length === 0 && parsed.problems.length === 0) {
      errors.push(`${document.id}: no question-and-answer units could be read from it`);
    }
    units.push(...parsed.units);
    for (const [, key] of document.text.matchAll(/\{\{(\w+)\}\}/g)) {
      if (!(String(key) in input.placeholders)) {
        errors.push(`${document.id}: placeholder {{${key}}} is not defined by the instance`);
      }
    }
  }
  if (units.length === 0) errors.push("the corpus has no units: there is nothing to answer from");
  for (const unit of units) {
    const size = unit.question.length + unit.answer.length;
    if (size > MAX_UNIT_CHARS) {
      errors.push(`${unit.id}: ${size} characters, over the ${MAX_UNIT_CHARS} limit for one unit`);
    }
  }

  const ids = new Set(units.map((u) => u.id));
  const links = input.links ?? [];
  for (const link of links) {
    for (const end of [link.from, link.to]) {
      if (!ids.has(end))
        errors.push(`link ${link.type} ${link.from} -> ${link.to}: no unit ${end}`);
    }
  }

  // The same question twice: a conflict within one customer type, a review item across types.
  const byQuestion = new Map<string, FaqUnit[]>();
  for (const unit of units) {
    const key = normalise(unit.question);
    byQuestion.set(key, [...(byQuestion.get(key) ?? []), unit]);
  }
  for (const group of byQuestion.values()) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const [a, b] = [group[i]!, group[j]!];
        if (a.segment === b.segment && normalise(a.answer) !== normalise(b.answer)) {
          const resolved = links.some(
            (l) =>
              l.type === "conflicts_with" &&
              l.resolved === true &&
              ((l.from === a.id && l.to === b.id) || (l.from === b.id && l.to === a.id)),
          );
          if (!resolved)
            errors.push(
              `unresolved conflict: ${a.id} and ${b.id} answer the same question differently`,
            );
        } else if (a.segment !== b.segment) {
          warnings.push(`repeated question across customer types: ${a.id} and ${b.id}`);
        }
      }
    }
  }

  for (const term of input.terms ?? []) {
    const using = units.filter((u) =>
      normalise(`${u.question} ${u.answer}`).includes(normalise(term)),
    );
    if (using.length >= HUB_TERM_MIN_UNITS) {
      warnings.push(
        `hub term "${term}" appears in ${using.length} units: follow it only when asked about`,
      );
    }
  }

  return { passed: errors.length === 0, errors, warnings, units };
}
