/**
 * Identifying-detail check for a client corpus or dataset. Everything in
 * the repository is fictional, so nothing in it may read like a real
 * platform's own text: web addresses, email addresses, phone numbers,
 * regulator reference numbers, a founding year, client counts or "leading"
 * claims.
 *
 * Names are checked too, but no name is kept here: a list of names inside
 * the repository would itself say what is being avoided. Set
 * EUNOMIA_LEAK_NAMES_FILE to a private file outside the repository (one
 * name or phrase per line, up to three words; `#` starts a comment) and
 * every 1- to 3-word phrase in the text is compared with it. Without the
 * setting, only the patterns below are checked.
 */
import { readFileSync } from "node:fs";

/** The private list's names, lowercase with single spaces; empty without the setting. */
function forbiddenNames(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const file = env.EUNOMIA_LEAK_NAMES_FILE;
  if (!file) return new Set();
  return new Set(
    readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .map((line) => (line.toLowerCase().match(/[a-z0-9]+/g) ?? []).join(" "))
      .filter((line) => line !== ""),
  );
}

/** Identifying details any real platform's text tends to carry, named by kind. */
const IDENTIFYING_PATTERNS: Array<[string, RegExp]> = [
  ["web address", /\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|co\.uk|org\.uk|uk|io)\b/i],
  ["email address", /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i],
  ["phone number", /(?:\+44\s?|\b0)\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}\b/],
  ["regulator reference", /\b(?:FRN|firm reference(?: number)?)\b|\bFCA\b[^.]{0,40}\b\d{6,7}\b/i],
  ["founding year", /\b(?:founded|established) in \d{4}\b/i],
  ["client count", /\b\d{1,3}(?:,\d{3})+\+?\s+(?:clients|customers|savers|users)\b/i],
  ["market claim", /\b(?:uk'?s|britain'?s) (?:leading|largest|biggest|number one)\b/i],
];

export interface Leak {
  kind: string;
  /** Where it was found, e.g. "faq-012"; the matched text is never echoed for a name. */
  where: string;
  detail: string;
}

/** Every 1- to 3-word phrase, lowercase, with punctuation as word breaks. */
function phrases(text: string): string[] {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const out: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    for (let n = 1; n <= 3 && i + n <= words.length; n += 1) {
      out.push(words.slice(i, i + n).join(" "));
    }
  }
  return out;
}

export function findLeaks(
  text: string,
  where: string,
  names: Set<string> = forbiddenNames(),
): Leak[] {
  const leaks: Leak[] = [];
  if (names.size > 0 && phrases(text).some((phrase) => names.has(phrase))) {
    // The name itself is not echoed: a test log is part of the repository too.
    leaks.push({ kind: "forbidden name", where, detail: "a name on the private list" });
  }
  for (const [kind, pattern] of IDENTIFYING_PATTERNS) {
    const match = pattern.exec(text);
    if (match) leaks.push({ kind, where, detail: match[0] });
  }
  return leaks;
}

/** Checks every string in every row of a JSONL file's text. */
export function findLeaksInJsonl(jsonl: string): Leak[] {
  const names = forbiddenNames();
  return jsonl
    .split("\n")
    .filter((line) => line.trim() !== "")
    .flatMap((line, index) => {
      const row = JSON.parse(line) as { id?: string };
      return findLeaks(line, row.id ?? `line ${index + 1}`, names);
    });
}
