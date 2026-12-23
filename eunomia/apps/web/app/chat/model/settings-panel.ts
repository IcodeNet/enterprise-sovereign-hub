/**
 * The Settings panel's data (GET /v1/dev/settings; E09, issue #10; doc 23,
 * section 3, item 3) and the plain words it is shown in. Read only: it shows
 * the settings in force that an administrator needs to know about, and changes
 * nothing. The server sends values only, never a secret: whether a database
 * is configured, not its address; how many origins are allowed, not which.
 *
 * Each row has a label, the value in words, and a one-line explanation that
 * names the setting that decides it, so no value is shown without its meaning.
 */

export type StateStore = "postgres" | "memory";

export type SettingsView = {
  database: { configured: boolean };
  strictAudit: { outcomes: string[]; allowed: string[] };
  rateLimits: { customerTurnsPerMinute: number; platformKeyCallsPerMinute: number };
  spendGuard: { on: boolean; monthlyCeilingGbp: number };
  sharedState: {
    rateLimits: StateStore;
    breakers: StateStore;
    idempotentReplies: StateStore;
    inboundReplayGuard: StateStore;
  };
  quotaBreakers:
    | { listed: true; open: Array<{ name: string; closesAt: string }> }
    | { listed: false; reason: string };
  allowedOrigins: { count: number };
  build: { release: string };
};

export type SettingsRow = {
  /** Stable id for the page and the tests. */
  id: string;
  label: string;
  value: string;
  explanation: string;
  /** Where to read more, when the explanation names a document. */
  link?: { href: string; text: string };
};

/** The runbook for resetting a model quota breaker by hand. */
export const QUOTA_BREAKER_RUNBOOK_URL =
  "https://github.com/IcodeNet/enterprise-sovereign-hub/blob/industrialisation/eunomia/eunomia/docs/runbooks/model-quota-breaker.md";

/** Where the settings are described in full (the E09 inventory, section 1.5). */
export const SETTINGS_INVENTORY_URL =
  "https://github.com/IcodeNet/enterprise-sovereign-hub/blob/industrialisation/eunomia/eunomia/docs/industrialisation/23-e09-admin-portal-inventory.md#15-settings-an-administrator-would-need";

/** What each audited turn outcome means (the policy audit log's outcome ids). */
const OUTCOME_MEANING: Record<string, string> = {
  input_blocked: "the message was blocked by the safety checks",
  policy_denied: "the rules refused the request",
  policy_misconfiguration: "the rules could not be applied because they are set up wrongly",
};

/** An outcome id with its meaning, e.g. "policy_denied (the rules refused the request)". */
export function outcomeLabel(outcome: string): string {
  const meaning = OUTCOME_MEANING[outcome];
  return meaning ? `${outcome} (${meaning})` : `${outcome} (not described here yet)`;
}

function storeWords(store: StateStore): string {
  return store === "postgres" ? "PostgreSQL (shared by every API copy)" : "memory (this copy only)";
}

/** "14:05 on 16 Dec 2026 (UTC)" style, so a closing time reads without a time zone guess. */
export function closingTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const time = date.toISOString().slice(11, 16);
  const day = date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  return `${time} on ${day} (UTC)`;
}

/** A breaker's name in words: "compose:gpt-4o" is the online model gpt-4o. */
function breakerName(name: string): string {
  return name.startsWith("compose:") ? `the model ${name.slice("compose:".length)}` : name;
}

function quotaBreakerValue(breakers: SettingsView["quotaBreakers"]): string {
  if (!breakers.listed) {
    return breakers.reason === "breakers kept in memory"
      ? "Not listed: breakers are kept in this copy's memory"
      : "Could not be read just now";
  }
  if (breakers.open.length === 0) return "None open";
  return breakers.open
    .map((row) => `${breakerName(row.name)}, closes at ${closingTime(row.closesAt)}`)
    .join("; ");
}

/** Every row of the panel, in the order shown. */
export function settingsRows(view: SettingsView): SettingsRow[] {
  const strict = view.strictAudit.outcomes;
  return [
    {
      id: "database",
      label: "Database configured",
      value: view.database.configured ? "Yes" : "No",
      explanation:
        "Whether EUNOMIA_DATABASE_URL is set. Without it records are kept in files. The address itself is never shown.",
    },
    {
      id: "strict-audit",
      label: "Strict audit outcomes",
      value:
        strict.length === 0 ? "None (the default)" : strict.map((o) => outcomeLabel(o)).join("; "),
      explanation: `EUNOMIA_POLICY_AUDIT_STRICT_OUTCOMES: a turn with one of these outcomes fails (503, service unavailable) if its audit record cannot be written. It may name only: ${view.strictAudit.allowed.map((o) => outcomeLabel(o)).join("; ")}.`,
    },
    {
      id: "customer-rate-limit",
      label: "Turns a minute per customer",
      value: String(view.rateLimits.customerTurnsPerMinute),
      explanation:
        "EUNOMIA_RATE_LIMIT_PER_MINUTE (default 30): over it, a customer is asked to wait (429, too many requests).",
    },
    {
      id: "key-rate-limit",
      label: "Calls a minute per partner key",
      value: String(view.rateLimits.platformKeyCallsPerMinute),
      explanation:
        "EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE (default 600): the limit for each partner system's platform key on the public API.",
    },
    {
      id: "spend-guard",
      label: "Paid-model spend guard",
      value: view.spendGuard.on
        ? `On, monthly ceiling £${view.spendGuard.monthlyCeilingGbp}`
        : `Off (ceiling would be £${view.spendGuard.monthlyCeilingGbp})`,
      explanation:
        "EUNOMIA_SPEND_GUARD and EUNOMIA_MONTHLY_CEILING_GBP: who may use paid models, and the most they may cost in a month before every turn uses the free offline model.",
    },
    {
      id: "shared-state",
      label: "Where shared state is kept",
      value: [
        `rate limits: ${storeWords(view.sharedState.rateLimits)}`,
        `breakers: ${storeWords(view.sharedState.breakers)}`,
        `replies kept for a retried request: ${storeWords(view.sharedState.idempotentReplies)}`,
        `ids of messages from other channels (kept to refuse a repeat): ${storeWords(view.sharedState.inboundReplayGuard)}`,
      ].join("; "),
      explanation:
        "With PostgreSQL, every copy of the API shares one count, one view of which models are down (a breaker stops calls to a model or tool that keeps failing) and one memory of requests already answered; in memory, each copy keeps its own.",
    },
    {
      id: "quota-breakers",
      label: "Open quota breakers",
      value: quotaBreakerValue(view.quotaBreakers),
      explanation:
        "A model whose paid quota ran out is not called until its breaker closes, by itself within an hour, or an operator resets it.",
      link: { href: QUOTA_BREAKER_RUNBOOK_URL, text: "Runbook: model quota breaker" },
    },
    {
      id: "allowed-origins",
      label: "Allowed web origins",
      value: String(view.allowedOrigins.count),
      explanation:
        "How many web addresses EUNOMIA_ALLOWED_ORIGINS lets call the API from a browser. Only the number is shown.",
    },
    {
      id: "build",
      label: "Build version",
      value: view.build.release,
      explanation:
        'EUNOMIA_RELEASE: the git commit this build was made from, also recorded on every trace; "dev" when the build was not given one.',
    },
  ];
}

/** The sentence shown when the settings could not be read; a 403 means the signed-in person is not a reviewer. */
export function settingsErrorMessage(status: number): string {
  if (status === 403)
    return "The Settings panel is for reviewers: sign in with a reviewer profile to read the settings in force.";
  if (status === 404)
    return "The Settings panel is not served by this server (its API is older than the staff page).";
  return `The settings could not be read (HTTP ${status}).`;
}
