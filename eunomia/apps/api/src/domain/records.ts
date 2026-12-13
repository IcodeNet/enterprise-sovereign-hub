/**
 * Record lookups (docs/platform-tools.md): a question about the customer's
 * own record ("what's my council tax balance?") answered from the platform's
 * own system. The layers split it:
 *
 * - core (this file): the "record" intent, the output check, the reply;
 * - domain (`pack.json`, `records`): which record tools exist, the phrases
 *   that ask for each, the fields each returns, and the reply's wording;
 * - platform (`clients/<id>/tools.json`): where each tool reads from.
 *
 * The reply is filled from the pack's wording and the checked fields only:
 * no model words it offline, and a figure the platform did not send is never
 * shown. A field the pack does not name is dropped before anything sees it.
 */
import { z } from "zod";
import { aroundToolCall, issuesOf, ToolContractError } from "@eunomia/tools/kit";
import type { AgentRunResult } from "../agent/eunomia-agent.js";
import type { DomainPack } from "./domain-pack.js";
import { CORE_LOCALE, formatDay, formatMoney, type InstallationLocale } from "./locale.js";

export type RecordFieldType = "money" | "date" | "text" | "integer" | "boolean";

export interface RecordField {
  type: RecordFieldType;
  /** The row label the customer sees ("Left to pay this year"). */
  label: string;
  /** May be missing or null in the platform's answer (a part using it is then left out). */
  optional?: boolean;
}

export interface RecordToolSpec {
  /** The evidence card's title. */
  title: string;
  /** The data system as the evidence names it ("Council tax records"). */
  source: string;
  /** Phrases (regular expressions, case ignored) that ask for this record. */
  match: string[];
  fields: Record<string, RecordField>;
  /** The reply, part by part; a part naming a field the answer lacks is left out. */
  reply: Array<{ text: string }>;
  /** Said with every answer from this record (what it covers). */
  notes?: string[];
}

const FIELD_TYPES: readonly RecordFieldType[] = ["money", "date", "text", "integer", "boolean"];
/** A record tool's name: the same shape as the core's own tool names. */
const TOOL_NAME = /^[a-z][A-Za-z0-9]{2,63}$/;
const FIELD_NAME = /^[a-z][A-Za-z0-9]{0,63}$/;
const PLACEHOLDER = /\{([A-Za-z0-9]+)\}/g;

/** The pack's record tools, notes for people left out. */
export function recordTools(pack: DomainPack | undefined): Record<string, RecordToolSpec> {
  if (!pack?.records || !pack.intents.includes("record")) return {};
  return Object.fromEntries(Object.entries(pack.records).filter(([name]) => !name.startsWith("_")));
}

/**
 * What is wrong with the pack's record tools, for the setup check; empty:
 * nothing. A pack that fails is not used: no record tool runs (fail closed).
 */
export function recordSpecErrors(pack: DomainPack): string[] {
  const errors: string[] = [];
  for (const [name, spec] of Object.entries(recordTools(pack))) {
    if (!TOOL_NAME.test(name)) errors.push(`${name}: not a tool name`);
    if (!spec.title || !spec.source) errors.push(`${name}: needs a title and a source`);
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
    const fields = Object.entries(spec.fields ?? {}).filter(([field]) => !field.startsWith("_"));
    if (fields.length === 0) errors.push(`${name}: names no field`);
    for (const [field, def] of fields) {
      if (!FIELD_NAME.test(field)) errors.push(`${name}: ${field} is not a field name`);
      if (!FIELD_TYPES.includes(def.type))
        errors.push(`${name}.${field}: unknown type ${def.type}`);
      if (!def.label) errors.push(`${name}.${field}: needs a label`);
    }
    if (!Array.isArray(spec.reply) || spec.reply.length === 0) {
      errors.push(`${name}: has no reply`);
    }
    for (const part of spec.reply ?? []) {
      for (const [, field] of part.text.matchAll(PLACEHOLDER)) {
        if (!field || !(field in (spec.fields ?? {}))) {
          errors.push(`${name}: the reply names {${field}}, which is not one of its fields`);
        }
      }
    }
  }
  return errors;
}

/**
 * The record tool a message asks for, by the pack's phrases, among those the
 * platform has bound; null: none. An unbound tool is not offered: telling a
 * resident "I can't reach your account details right now" about a system
 * that was never connected would be untrue, so the question goes to the
 * fallback (the FAQ) as before, and the installation panel shows the gap.
 */
export function recordToolFor(
  message: string,
  pack: DomainPack | undefined,
  bound: (tool: string) => boolean,
): string | null {
  for (const [name, spec] of Object.entries(recordTools(pack))) {
    if (!bound(name)) continue;
    if (spec.match.some((phrase) => new RegExp(phrase, "i").test(message))) return name;
  }
  return null;
}

/** A sum in this installation's currency: one in any other is a broken answer, never converted. */
const money = (currency: string) =>
  z.object({ currency: z.literal(currency), minorUnits: z.number().int() });
const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

function fieldSchema(type: RecordFieldType, currency: string): z.ZodType {
  switch (type) {
    case "money":
      return money(currency);
    case "date":
      return ISO_DATE;
    case "text":
      return z.string().max(200);
    case "integer":
      return z.number().int();
    case "boolean":
      return z.boolean();
  }
}

/** The answer's shape: only the fields the pack names (any other is dropped), each of its type. */
export function recordOutputSchema(
  spec: RecordToolSpec,
  locale: InstallationLocale = CORE_LOCALE,
): z.ZodType<Record<string, unknown>> {
  const shape = Object.fromEntries(
    Object.entries(spec.fields)
      .filter(([field]) => !field.startsWith("_"))
      .map(([field, def]) => {
        const schema = fieldSchema(def.type, locale.currency);
        return [field, def.optional ? schema.nullable().optional() : schema];
      }),
  );
  return z.object(shape) as z.ZodType<Record<string, unknown>>;
}

function display(type: RecordFieldType, value: unknown, locale: InstallationLocale): string {
  switch (type) {
    case "money":
      return formatMoney((value as { minorUnits: number }).minorUnits, locale);
    case "date":
      return formatDay(value as string, locale);
    case "boolean":
      return value ? "Yes" : "No";
    default:
      return String(value);
  }
}

/** The reply and its evidence card, from the checked fields only. */
export function recordReply(input: {
  tool: string;
  spec: RecordToolSpec;
  data: Record<string, unknown>;
  classifier: string;
  asOf: string;
  /** Where the platform's answer came from (its host), for the evidence's version line. */
  origin: string;
  /** How this installation writes money and dates; the core's when missing. */
  locale?: InstallationLocale;
}): AgentRunResult {
  const { tool, spec, data } = input;
  const shown = new Map<string, string>();
  for (const [field, def] of Object.entries(spec.fields)) {
    if (field.startsWith("_")) continue;
    const value = data[field];
    if (value !== undefined && value !== null)
      shown.set(field, display(def.type, value, input.locale ?? CORE_LOCALE));
  }
  const reply = spec.reply
    .filter((part) => [...part.text.matchAll(PLACEHOLDER)].every(([, f]) => f && shown.has(f)))
    .map((part) => part.text.replace(PLACEHOLDER, (_, f: string) => shown.get(f) ?? ""))
    .join(" ");
  return {
    intent: "record",
    reply,
    toolCalled: tool,
    classifier: input.classifier,
    toolResult: {
      title: spec.title,
      rows: [...shown].map(([field, value]) => ({
        label: spec.fields[field]?.label ?? field,
        value,
      })),
      evidence: {
        tool,
        source: spec.source,
        asOf: input.asOf,
        version: `platform: ${input.origin}`,
        notes: spec.notes ?? [],
      },
    },
    hints: [],
  };
}

/** Reads one record from the platform's own system: its raw answer, not yet checked. */
export type RecordReader = (
  tool: string,
  customerId: string,
  signal?: AbortSignal,
) => Promise<{ data: unknown; origin: string }>;

/** The platform's bound record tools (from its tools.json) and how to read them. */
export interface RecordSource {
  bound(tool: string): boolean;
  read: RecordReader;
}

/**
 * One record turn: read, check against the pack's fields, reply. A broken
 * answer throws ToolContractError (not retried: it would break the same way);
 * any other failure throws, and the turn's tool step retries once and then
 * gives the "can't reach your account details" reply.
 */
export async function answerRecord(input: {
  tool: string;
  spec: RecordToolSpec;
  read: RecordReader;
  customerId: string;
  classifier: string;
  asOf: string;
  signal?: AbortSignal;
  /** How this installation writes money and dates, and the only currency it accepts. */
  locale?: InstallationLocale;
}): Promise<AgentRunResult> {
  const locale = input.locale ?? CORE_LOCALE;
  const schema = recordOutputSchema(input.spec, locale);
  const { data, origin } = await aroundToolCall(
    { tool: input.tool, source: input.spec.source, input: {} },
    async () => {
      const answer = await input.read(input.tool, input.customerId, input.signal);
      const checked = schema.safeParse(answer.data);
      if (!checked.success) {
        throw new ToolContractError(input.tool, "output", issuesOf(checked.error));
      }
      return { data: checked.data, origin: answer.origin };
    },
  );
  return recordReply({
    tool: input.tool,
    spec: input.spec,
    data,
    classifier: input.classifier,
    asOf: input.asOf,
    origin,
    locale,
  });
}
