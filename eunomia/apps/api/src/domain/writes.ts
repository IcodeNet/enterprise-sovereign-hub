/**
 * Writes (docs/platform-tools.md, "Writes"): a change the platform makes on
 * the customer's account, such as giving notice on a notice account. The
 * layers split it as they split record reads:
 *
 * - core: which writes exist at all (WRITE_KINDS), what each card shows and
 *   what each request carries (writes/), the confirmation, the record;
 * - domain (`pack.json`, `writes`): which of them the domain offers, the
 *   phrases that ask for each, and the wording of the card and the result;
 * - platform (`clients/<id>/tools.json`): the endpoint that makes the
 *   change, and whether a write once made can be undone there.
 *
 * Owner decisions, 2026-11-27: the first write is giving notice; the
 * customer's own confirmation is enough (no reviewer); councils use the
 * same path with their own writes. 2026-11-28: a council's first write is
 * reporting a missed bin, and the council's own system says until when a
 * collection may be reported.
 */
import type { DomainPack } from "./domain-pack.js";

/** The wording a pack gives one write; each text may name only its own placeholders. */
export interface WriteSpec {
  /** The card's title and the trace's name for it ("Give notice"). */
  title: string;
  /** Phrases (regular expressions, case ignored) that ask for this write. */
  match: string[];
  /** Said above the card: what to do, and that nothing is sent before Confirm. */
  offer: string;
  /** The heading over the card's choices ("Account", "Collection"). */
  legend: string;
  /** One line per choice the card offers (an account: when only the whole can be chosen). */
  option: string;
  /**
   * The line for an account whose bank lets the customer choose part of it
   * (giving notice: the product's partialNotice). Absent: every account is
   * offered for the whole only, whatever the bank allows.
   */
  optionPart?: string;
  /** The Confirm button's words. */
  confirmLabel: string;
  /** Shown on the card when the platform cannot undo the write once made. */
  notUndoable: string;
  /** The reply when the customer has nothing this write applies to. */
  none: string;
  /** The platform made the change. */
  done: string;
  /** The platform said no, with its reason. */
  refused: string;
  /** No answer we could trust: never read as done. */
  unconfirmed: string;
}

/** Texts a pack may leave out; each is checked like the rest when it is there. */
const OPTIONAL_TEXTS = new Set<string>(["optionPart"]);

const TEXTS = [
  "title",
  "offer",
  "legend",
  "option",
  "optionPart",
  "confirmLabel",
  "notUndoable",
  "none",
  "done",
  "refused",
  "unconfirmed",
] as const satisfies ReadonlyArray<keyof WriteSpec>;

/**
 * The writes the core knows how to run, and the placeholders each text may
 * use. A pack naming any other write fails its check: a write needs core
 * code (which accounts it applies to, what the request carries), never
 * wording alone.
 */
export const WRITE_KINDS: Record<string, Partial<Record<(typeof TEXTS)[number], string[]>>> = {
  giveNotice: {
    option: ["account", "balance", "availableOn"],
    optionPart: ["account", "balance", "availableOn", "minAmount", "maxAmount"],
    done: ["account", "amount", "availableOn", "reference"],
    refused: ["account", "amount", "reason"],
    unconfirmed: ["account", "amount"],
  },
  /**
   * A council resident's missed bin: one of the collections the council's
   * system says may still be reported (writes/kinds.ts), named by its bins
   * and its day.
   */
  reportMissedBin: {
    option: ["bins", "date", "reportableUntil"],
    done: ["bins", "date", "reference"],
    refused: ["bins", "date", "reason"],
    unconfirmed: ["bins", "date"],
  },
};

const PLACEHOLDER = /\{([A-Za-z0-9]+)\}/g;

/** The pack's writes, notes for people left out; none unless `intents` lists "write". */
export function writeSpecs(pack: DomainPack | undefined): Record<string, WriteSpec> {
  if (!pack?.writes || !pack.intents.includes("write")) return {};
  return Object.fromEntries(Object.entries(pack.writes).filter(([name]) => !name.startsWith("_")));
}

/**
 * What is wrong with the pack's writes, for the setup check; empty: nothing.
 * A tools.json binding a write of a pack that fails binds nothing.
 */
export function writeSpecErrors(pack: DomainPack): string[] {
  const errors: string[] = [];
  for (const [name, spec] of Object.entries(writeSpecs(pack))) {
    const kind = WRITE_KINDS[name];
    if (!kind) {
      errors.push(`${name}: not a write the core can run (${Object.keys(WRITE_KINDS).join(", ")})`);
      continue;
    }
    if (!Array.isArray(spec.match) || spec.match.length === 0) {
      errors.push(`${name}: names no phrase that asks for it`);
    }
    for (const phrase of spec.match ?? []) {
      try {
        RegExp(phrase, "i");
      } catch {
        errors.push(`${name}: phrase ${JSON.stringify(phrase)} is not a regular expression`);
      }
    }
    for (const text of TEXTS) {
      const value = spec[text];
      if (value === undefined && OPTIONAL_TEXTS.has(text)) continue;
      if (typeof value !== "string" || value.trim() === "") {
        errors.push(`${name}: needs "${text}"`);
        continue;
      }
      const allowed = kind[text] ?? [];
      for (const [, placeholder] of value.matchAll(PLACEHOLDER)) {
        if (!placeholder || !allowed.includes(placeholder)) {
          errors.push(
            `${name}.${text}: names {${placeholder}}, which it cannot use (${allowed.length ? allowed.join(", ") : "none"})`,
          );
        }
      }
    }
  }
  return errors;
}

/**
 * The write a message asks for, by the pack's phrases, among those the
 * platform has bound; null: none. An unbound write is never offered: the
 * question goes on as before (the FAQ says how to give notice), so the
 * customer is never shown a card whose request could not be sent.
 */
export function writeFor(
  message: string,
  pack: DomainPack | undefined,
  bound: (write: string) => boolean,
): string | null {
  for (const [name, spec] of Object.entries(writeSpecs(pack))) {
    if (!bound(name)) continue;
    if (spec.match.some((phrase) => new RegExp(phrase, "i").test(message))) return name;
  }
  return null;
}

/** A text with its placeholders filled; a missing value is left as it is, which the tests catch. */
export function fillWording(text: string, values: Record<string, string>): string {
  return text.replace(PLACEHOLDER, (whole, name: string) => values[name] ?? whole);
}
