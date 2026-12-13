/**
 * Masks personal data in everything a trace exports (inputs, outputs,
 * metadata). Runs inside the process, before a span leaves it, so a trace
 * store never holds what it would then have to erase.
 *
 * Two passes: fields whose name says they hold personal data are replaced
 * whole, whatever their value; every other string is scanned for the
 * patterns below. Money amounts, rates and product names stay readable,
 * because a trace that hides the figures cannot show why a reply was wrong.
 *
 * Fields named like a credential (a secret, an API key, a token, a cookie,
 * a request signature) are replaced whole too: see isCredentialKey.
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

/**
 * Endings that mark a field as holding a credential, compared after
 * normaliseKey (so `apiKey`, `api_key`, `API-KEY` and `x-api-key` all end in
 * "apikey"). An ending, not a whole name, so `client_secret`, `refresh_token`,
 * `set-cookie` and the platform's `eunomia-signature` header are all caught.
 * Plural counters such as `totalTokens` end in "tokens" and stay readable.
 */
const CREDENTIAL_ENDINGS = [
  "secret",
  "token",
  "password",
  "passphrase",
  "authorization",
  "apikey",
  "privatekey",
  "secretkey",
  "accesskey",
  "signature",
  "cookie",
  "credential",
  "credentials",
] as const;

/** True when a field's name says it holds a credential. Case, dashes and underscores are ignored. */
export function isCredentialKey(key: string): boolean {
  const normalised = normaliseKey(key);
  return CREDENTIAL_ENDINGS.some((ending) => normalised.endsWith(ending));
}

/**
 * The trace mask's name rule: true when a field with this name is replaced
 * whole (a personal-data field or a credential). The API logger runs the
 * same rule (log-redaction.ts), so a log line hides what a trace hides.
 */
export function isMaskedKey(key: string): boolean {
  return PERSONAL_FIELDS.has(normaliseKey(key)) || isCredentialKey(key);
}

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
    out[key] = isMaskedKey(key) ? MASKED : maskTraceData(inner, depth + 1);
  }
  return out;
}
