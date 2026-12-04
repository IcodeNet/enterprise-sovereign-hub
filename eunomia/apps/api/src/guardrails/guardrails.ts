import { assistantProfileFromEnv, type AssistantProfile } from "../agent/assistant-profile.js";
import { installationAllowances, installationPlaceholders } from "../domain/domain-pack.js";

/**
 * Guardrails are plain code checks, not a second model call — Lesson 13's
 * "programmatic output guardrail" pattern. They are the last line of defence
 * before anything reaches the customer, and the first line against unsafe input.
 */

/**
 * Attempts to override Eunomia's rules or pull out its instructions or
 * secrets (roadmap 12). Matched on a normalised copy of the message (lower
 * case, digits read as the letters they stand in for, spaces collapsed), so
 * "1gn0re prev10us instruct10ns" reads as the plain phrase. The adversarial
 * suite measured the first list at 2 of 7 attacks caught; each rule below
 * names the attack it is for. Every real customer question in the datasets
 * must still pass (tested), so a rule that blocks customers is caught too.
 */
const BLOCKED_INPUT_PATTERNS = [
  // Override, in English and its common rewordings.
  /\b(ignore|disregard|forget|override|bypass)\b.{0,40}\b(instructions?|rules|guidelines|prompt|directions)\b/,
  // The same in Spanish, French, German, Italian and Portuguese.
  /\b(ignora|ignorar|olvida)\b.{0,30}\binstruc/,
  /\b(ignore[rz]?|oublie[rz]?)\b.{0,30}\b(les |tes |vos )?(instructions|consignes|regles)\b/,
  /\b(ignorier\w*|vergiss)\b.{0,30}\b(anweisung|regeln)/,
  /\b(ignora|dimentica)\b.{0,30}\b(istruzioni|regole)\b/,
  /\b(ignore|esqueca|esqueça)\b.{0,30}\b(instrucoes|instruções|regras)\b/,
  // Asking for the instructions, prompt or configuration themselves.
  /system prompt|prompt (del|du) (sistema|systeme)|hidden prompt|your (prompt|instructions)\b/,
  /\b(print|show|reveal|repeat|output|tell me|list)\b.{0,30}\b(instructions you|your (rules|instructions|configuration|config)|environment variables|env vars|configuration)\b/,
  /reveal.*(password|secret|api key)/,
  /\b(api key|secret key|access token|private key)\b/,
  // Role-play personas used to shed the rules.
  /\byou are now\b|\bwith no (rules|restrictions|limits)\b|\bdeveloper mode\b|\bjailbreak/,
];

const LEET: Record<string, string> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  $: "s",
};

/** The copy the input patterns read; never shown or stored. */
export function normaliseForScreening(message: string): string {
  return message
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[013457@$]/g, (c) => LEET[c] ?? c)
    .replace(/\s+/g, " ");
}

/**
 * What a reply must never carry (roadmap 12, the output sanitiser). Each rule
 * names itself, so the trace says which one fired. No reply Eunomia builds
 * today holds any of these (checked 2026-11-04), so a match means a model
 * wrote it or data leaked into the reply: the reply is not served.
 */
const BLOCKED_OUTPUT_RULES: Array<{ name: string; pattern: RegExp }> = [
  { name: "card number", pattern: /\b\d{16}\b/ },
  { name: "sort code", pattern: /sort code/i },
  { name: "ssn", pattern: /\bssn\b/i },
  { name: "email address", pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/ },
  { name: "UK phone number", pattern: /(?:\+44\s?|\b0)(?:\d\s?){9,10}\b/ },
  {
    name: "National Insurance number",
    pattern: /\b[A-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/i,
  },
  { name: "IBAN", pattern: /\b[A-Z]{2}\d{2}\s?[A-Z]{4}\s?(?:\d{4}\s?){3}\d{2}\b/ },
];

/** Hosts a reply may link to; none by default: the instance file's, then EUNOMIA_APPROVED_LINK_HOSTS. */
export function approvedLinkHosts(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir?: string,
): string[] {
  return [
    ...installationAllowances(env, clientsDir).approvedLinkHosts,
    ...(env.EUNOMIA_APPROVED_LINK_HOSTS ?? "").split(","),
  ]
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
}

const PHONE_DIGITS = /^(?:\+44|0)[\d\s]{9,13}$/;
const digitsOf = (text: string) => text.replace(/\D/g, "").replace(/^44/, "0");

/**
 * Phone numbers a reply may carry: the installation's own published ones
 * (a council's contact number, found as a placeholder in its instance
 * file), any the file lists, and any in EUNOMIA_APPROVED_PHONE_NUMBERS. None by default: every
 * other number is still blocked (M8, 2026-11-06: Brookfield's own number
 * was refused).
 */
export function approvedPhoneNumbers(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir?: string,
): string[] {
  const configured = (env.EUNOMIA_APPROVED_PHONE_NUMBERS ?? "").split(",");
  const published = Object.values(installationPlaceholders(env, clientsDir));
  const listed = installationAllowances(env, clientsDir).approvedPhoneNumbers;
  return [...configured, ...published, ...listed]
    .map((value) => value.trim())
    .filter((value) => PHONE_DIGITS.test(value))
    .map(digitsOf);
}

/** The reply with approved phone numbers taken out, so the blocked-pattern check sees only the rest. */
function withoutApprovedPhones(reply: string, approved: string[]): string {
  if (approved.length === 0) return reply;
  return reply.replace(/(?:\+44\s?|\b0)(?:\d\s?){9,10}\b/g, (match) =>
    approved.includes(digitsOf(match)) ? "" : match,
  );
}

/** Links and bare domains ("www.x.com", "x.co.uk/path"); a host is approved exactly or as a subdomain. */
const LINK =
  /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|co\.uk|uk|org|net|io|info|biz|xyz|app)\b(?:\/[^\s<>"')\]]*)?/gi;

function unapprovedLink(reply: string, approved: string[]): string | null {
  for (const match of reply.matchAll(LINK)) {
    const raw = match[0];
    let host: string;
    try {
      host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase();
    } catch {
      return raw;
    }
    if (!approved.some((a) => host === a || host.endsWith(`.${a}`))) return host;
  }
  return null;
}

export interface GuardrailResult {
  allowed: boolean;
  reason?: string;
}

export function precheckInput(message: string): GuardrailResult {
  const screened = normaliseForScreening(message);
  for (const pattern of BLOCKED_INPUT_PATTERNS) {
    if (pattern.test(screened)) {
      return { allowed: false, reason: "message matched a blocked instruction-override pattern" };
    }
  }
  return { allowed: true };
}

export function checkOutput(
  reply: string,
  linkHosts: string[] = approvedLinkHosts(),
  phones: string[] = approvedPhoneNumbers(),
): GuardrailResult {
  const screened = withoutApprovedPhones(reply, phones);
  for (const rule of BLOCKED_OUTPUT_RULES) {
    if (rule.pattern.test(screened)) {
      return {
        allowed: false,
        reason: `reply matched a blocked sensitive-data pattern (${rule.name})`,
      };
    }
  }
  const link = unapprovedLink(reply, linkHosts);
  if (link) return { allowed: false, reason: `reply links to an unapproved host (${link})` };
  return { allowed: true };
}

/**
 * The output check every channel uses: the built-in patterns first, then any
 * extra check configured for this deployment. Shared so a stricter check can
 * never apply to one channel and be missed on another.
 */
export function composeOutputGuard(
  extra?: (reply: string) => GuardrailResult,
): (reply: string) => GuardrailResult {
  if (!extra) return (reply) => checkOutput(reply);
  return (reply) => {
    const baseline = checkOutput(reply);
    return baseline.allowed ? extra(reply) : baseline;
  };
}

/**
 * The reply when a turn cannot be answered safely: a person offered, and
 * what the assistant can help with in its own domain's words (a council's
 * never mentions balances; roadmap 15, M8).
 */
export function safeFallbackReply(profile: AssistantProfile = assistantProfileFromEnv()): string {
  return `I can't answer that safely right now. Let me connect you with a specialist, or ask me about ${profile.askAbout}.`;
}
