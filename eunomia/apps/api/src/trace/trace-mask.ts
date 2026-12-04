/**
 * Masks personal data in everything a trace exports (inputs, outputs,
 * metadata). Runs inside the process, before a span leaves it, so a trace
 * store never holds what it would then have to erase.
 *
 * Two passes: fields whose name says they hold personal data are replaced
 * whole, whatever their value; every other string is scanned for the
 * patterns below. Money amounts, rates and product names stay readable,
 * because a trace that hides the figures cannot show why a reply was wrong.
 */

const MASKED = "[masked]";

/** Field names that always hold personal data. Compared without case, dashes or underscores. */
const PERSONAL_FIELDS = new Set(
  [
    "email",
    "phone",
    "mobile",
    "address",
    "postcode",
    "dateOfBirth",
    "dob",
    "firstName",
    "lastName",
    "fullName",
    "customerName",
    "holderName",
    "accountNumber",
    "sortCode",
    "iban",
    "nationalInsuranceNumber",
    "niNumber",
    "authorization",
    "token",
    "password",
  ].map(normaliseKey),
);

const PATTERNS: Array<[RegExp, string]> = [
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]"],
  // UK sort code (12-34-56) before phone numbers, so its digits are not read as one.
  [/\b\d{2}-\d{2}-\d{2}\b/g, "[sort-code]"],
  [/\bGB\d{2}[A-Z]{4}\d{14}\b/gi, "[iban]"],
  [/\b[A-CEGHJ-PR-TW-Z]{2}\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/gi, "[ni-number]"],
  [/(?:\+44\s?|\b0)7\d{3}\s?\d{6}\b/g, "[phone]"],
  [/(?:\+44\s?|\b0)\d{2,4}\s?\d{3,4}\s?\d{3,4}\b/g, "[phone]"],
  // An 8-digit run is a UK account number; amounts carry a £ or a decimal part, so they are left alone.
  [/(?<![£\d.,])\b\d{8}\b(?!\d|[.,]\d)/g, "[account-number]"],
  [/\b[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b/g, "[postcode]"],
];

/** Strings longer than this are cut, so one oversized field cannot fill a trace. */
const MAX_STRING = 4_000;
const MAX_DEPTH = 8;

function normaliseKey(key: string): string {
  return key.toLowerCase().replace(/[-_]/g, "");
}

export function maskText(text: string): string {
  let masked = text;
  for (const [pattern, replacement] of PATTERNS) masked = masked.replace(pattern, replacement);
  return masked.length > MAX_STRING ? `${masked.slice(0, MAX_STRING)}…[cut]` : masked;
}

export function maskTraceData(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return maskText(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return "[too deep]";
  if (Array.isArray(value)) return value.map((item) => maskTraceData(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] = PERSONAL_FIELDS.has(normaliseKey(key)) ? MASKED : maskTraceData(inner, depth + 1);
  }
  return out;
}
