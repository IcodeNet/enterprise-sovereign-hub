/**
 * The read-only Settings panel's answer (E09, issue #10; doc 23, section 3,
 * item 3, docs/industrialisation/23-e09-admin-portal-inventory.md): the
 * settings in force that an administrator needs to know about, as values only.
 *
 * **No secret, ever.** The answer is built field by field from SETTINGS_FIELDS
 * below, an explicit allowlist; nothing here copies the configuration or the
 * environment as a whole. Where a setting is itself a secret, or contains
 * one, only a yes or no or a count is given:
 * - the database: whether one is configured (yes or no), never its address;
 * - the allowed browser origins (EUNOMIA_ALLOWED_ORIGINS): how many, not which.
 * A failed read of the open quota breakers is shown as "could not be read",
 * never with the error's own text (a database error can name its host).
 *
 * The strict audit outcomes are the value the server parsed at start
 * (resolvePolicyAuditStrictOutcomes in server.ts); nothing in policy-audit/
 * is changed or called here.
 *
 * Reviewers only (the Policy Studio's `policy.view` in auth/permissions.ts,
 * reused: a permission of its own would be an owner decision), with developer
 * tools on or off, for the staff page `/admin` (routes/dev-settings.ts).
 */
import type { OpenQuotaBreaker } from "../shared/circuit-breaker.js";

/** The route that serves this answer; reviewers only, served with developer tools on or off (the staff page). */
export const SETTINGS_PANEL_ROUTE = "GET /v1/dev/settings";

/** Where a piece of state shared between API copies is kept. */
export type StateStore = "postgres" | "memory";

export interface SettingsView {
  /** Whether EUNOMIA_DATABASE_URL is set. Never the address itself. */
  database: { configured: boolean };
  /** EUNOMIA_POLICY_AUDIT_STRICT_OUTCOMES, as the server parsed it at start. */
  strictAudit: {
    /** The turn outcomes that fail with 503 when their audit record cannot be written; empty: none. */
    outcomes: string[];
    /** The outcomes the setting may name. */
    allowed: string[];
  };
  rateLimits: {
    /** Turns a minute each customer may take (EUNOMIA_RATE_LIMIT_PER_MINUTE, default 30). */
    customerTurnsPerMinute: number;
    /** Calls a minute each platform key may make (EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE, default 600). */
    platformKeyCallsPerMinute: number;
  };
  /** The paid-model spend guard: on or off, and the monthly ceiling in pounds. */
  spendGuard: { on: boolean; monthlyCeilingGbp: number };
  /** Where each kind of state shared between API copies is kept. */
  sharedState: {
    rateLimits: StateStore;
    breakers: StateStore;
    idempotentReplies: StateStore;
    inboundReplayGuard: StateStore;
  };
  /**
   * Model quota breakers still open, each with when it closes. Only listed
   * when the breakers are kept in PostgreSQL ("not listed" otherwise).
   */
  quotaBreakers:
    | { listed: true; open: OpenQuotaBreaker[] }
    | { listed: false; reason: "breakers kept in memory" | "could not be read" };
  /** How many browser origins may call the API (EUNOMIA_ALLOWED_ORIGINS). Never the list. */
  allowedOrigins: { count: number };
  /** EUNOMIA_RELEASE: the commit this build was made from, or "dev". */
  build: { release: string };
}

/** The answer's fields, in order: the allowlist. A test pins the answer to exactly these. */
export const SETTINGS_FIELDS = [
  "database",
  "strictAudit",
  "rateLimits",
  "spendGuard",
  "sharedState",
  "quotaBreakers",
  "allowedOrigins",
  "build",
] as const satisfies ReadonlyArray<keyof SettingsView>;

/** What the server knows at start, handed to the route by buildApp. */
export interface SettingsSources {
  databaseConfigured: boolean;
  strictAuditOutcomes: readonly string[];
  strictAuditAllowed: readonly string[];
  customerTurnsPerMinute: number;
  platformKeyCallsPerMinute: number;
  spendGuardOn: boolean;
  monthlyCeilingGbp: number;
  sharedState: SettingsView["sharedState"];
  /** Lists the open quota breakers; null when the breakers are kept in memory. */
  openQuotaBreakers: (() => Promise<OpenQuotaBreaker[]>) | null;
  allowedOriginsCount: number;
  release: string;
  /** Told when the open breakers could not be read; the answer only says so. */
  onBreakerReadError?: (error: unknown) => void;
}

/** The release name as the traces record it (trace/versions.ts): EUNOMIA_RELEASE, or "dev". */
export function releaseFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return env.EUNOMIA_RELEASE?.trim() || "dev";
}

/**
 * Builds the answer from the allowlisted sources, one field at a time. Each
 * value is copied into a new plain value (a boolean, a number, a short word
 * or a list of short words), so nothing else travels with it.
 */
export async function settingsView(sources: SettingsSources): Promise<SettingsView> {
  let quotaBreakers: SettingsView["quotaBreakers"];
  if (sources.openQuotaBreakers === null) {
    quotaBreakers = { listed: false, reason: "breakers kept in memory" };
  } else {
    try {
      const open = await sources.openQuotaBreakers();
      quotaBreakers = {
        listed: true,
        open: open.map((row) => ({ name: String(row.name), closesAt: String(row.closesAt) })),
      };
    } catch (error: unknown) {
      sources.onBreakerReadError?.(error);
      quotaBreakers = { listed: false, reason: "could not be read" };
    }
  }
  return {
    database: { configured: sources.databaseConfigured === true },
    strictAudit: {
      outcomes: sources.strictAuditOutcomes.map(String),
      allowed: sources.strictAuditAllowed.map(String),
    },
    rateLimits: {
      customerTurnsPerMinute: Number(sources.customerTurnsPerMinute),
      platformKeyCallsPerMinute: Number(sources.platformKeyCallsPerMinute),
    },
    spendGuard: {
      on: sources.spendGuardOn === true,
      monthlyCeilingGbp: Number(sources.monthlyCeilingGbp),
    },
    sharedState: {
      rateLimits: sources.sharedState.rateLimits,
      breakers: sources.sharedState.breakers,
      idempotentReplies: sources.sharedState.idempotentReplies,
      inboundReplayGuard: sources.sharedState.inboundReplayGuard,
    },
    quotaBreakers,
    allowedOrigins: { count: Number(sources.allowedOriginsCount) },
    build: { release: String(sources.release) },
  };
}
