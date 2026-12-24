/**
 * The Policy Studio's answer (E04, issue #5; doc 14, section 5, items 2 and
 * 5): today's rules as JSON, read from the code's own tables at the moment
 * it is asked, never copied, with a fingerprint of each rule set.
 *
 * Kept apart from the route (routes/dev-policy.ts) so the turn's recorded
 * versions (trace/versions.ts) can read the same tables without loading the
 * sign-in module, which refuses to load outside a server or a test unless
 * sign-in is configured (the evaluation scripts read the versions too).
 *
 * The id numbers R1 to R9 are the rule sets of
 * docs/industrialisation/14-e04-policy-inventory.md, section 1.
 */
import type { AuthenticatedUser } from "../auth/identity.js";
import { ACTION_ROLES, canSeeRecord, listScope } from "../auth/permissions.js";
import { ANY_SIGNED_IN_ROUTES } from "../auth/role-routes.js";
import {
  evaluateIntentPolicy,
  type ApprovalActionType,
  type PolicyActionClass,
  type PolicyRiskTier,
} from "../agent/action-policy.js";
import type { Intent } from "../agent/intent-classifier.js";
import { evaluateToolAuthority, getToolAuthorityRegistry } from "../agent/tool-authority-policy.js";
import { CLIENTS_DIR } from "../shared/installation-paths.js";
import { DOMAINS_DIR, domainPack, installationSettings } from "../domain/domain-pack.js";
import { KNOWN_INTENTS } from "../domain/pack-shape.js";
import { recordTools } from "../domain/records.js";
import { writeSpecs } from "../domain/writes.js";
import { publicKeyLimitPerMinute } from "../platform/authenticate.js";
import { KEY_SCOPES, type KeyScope } from "../platform/keys.js";
import { devToolsEnabled } from "../shared/dev-tools.js";
import { SETTINGS_PANEL_ROUTE } from "../admin/settings-view.js";
import { PARTNERS_PANEL_ROUTE } from "../admin/partners-view.js";
import {
  APPROVAL_DECISION_ROUTE,
  CHALLENGE_STATUS_ROUTE,
  REVIEW_QUEUE_ROUTE,
} from "../admin/review-queue-view.js";
import { OFFER_TTL_MS, RETRY_WINDOW_MS, STALE_SENDING_MS } from "../writes/service.js";
import { ruleSetFingerprints, type RuleSetFingerprints } from "./rule-set-versions.js";

/** This route, as the role matrix and the route counts name it. */
export const POLICY_STUDIO_ROUTE = "GET /v1/dev/policy";

/** One row of R1. `intent` is null for the deny-by-default row: an intent no rule names. */
export interface IntentDecisionRow {
  intent: Intent | null;
  allowed: boolean;
  reason: string;
  riskTier: PolicyRiskTier;
  actionClass: PolicyActionClass;
  requiresReviewerApproval: boolean;
  approvalActionType: ApprovalActionType | null;
}

export interface PolicyStudioView {
  /** Which installation and domain these rules are for. */
  installation: string;
  domain: string;
  r1IntentPolicy: { rows: IntentDecisionRow[] };
  r2ToolAuthority: {
    rows: Array<{
      tool: string;
      action: string;
      allowedIntents: Intent[];
      requiresReviewerApproval: boolean;
    }>;
    /** What a tool the registry does not list gets: always refused. */
    unlistedTool: { allowed: boolean; reason: string };
  };
  r3Roles: {
    actions: Array<{ action: string; role: AuthenticatedUser["role"]; refusal: string }>;
    records: {
      customerSeesOwn: boolean;
      customerSeesOthers: boolean;
      reviewerSeesOthers: boolean;
      customerListIsOwnOnly: boolean;
      reviewerListIsEveryone: boolean;
    };
    anySignedInRoutes: Array<{
      route: string;
      kind: string;
      reason: string;
      devToolsOnly: boolean;
    }>;
  };
  r5DomainPack: {
    intents: Intent[];
    fallbackIntent: Intent | null;
    features: { goals: boolean; suggestions: string; builtinFaq: boolean };
    dataReads: string[];
    recordTools: string[];
    writeTools: string[];
  };
  r7CardTimeLimits: {
    offerMinutes: number;
    unansweredSendSeconds: number;
    retryHours: number;
  };
  r8PlatformKeys: {
    scopes: KeyScope[];
    /** The public API routes and the scope each asks for; empty when the public API is not served. */
    routes: Array<{ route: string; scope: KeyScope }>;
    limitPerMinute: number;
    /** Whether the limit was set by EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE or is the default. */
    limitFrom: "setting" | "default";
  };
  r9DevTools: {
    /** Whether developer tools are on in this server (the switch as the server was built with it). */
    enabled: boolean;
    /** EUNOMIA_DEV_TOOLS when it is "on" or "off"; null when unset or any other value (ignored). */
    setting: "on" | "off" | null;
    nodeEnvIsProduction: boolean;
    /** What the environment alone would decide (devToolsEnabled). */
    fromEnvironment: boolean;
    developerRoutes: string[];
    /** Reviewer-only routes of the staff page `/admin`, served whether the switch is on or off. */
    staffPageRoutes: string[];
  };
  /**
   * A short fingerprint of each rule set's table above (doc 14, section 5,
   * item 2; policy/rule-set-versions.ts): any edit to a table gives that rule
   * set a new value, so a turn's recorded fingerprints say which rules decided it.
   */
  ruleSetFingerprints: RuleSetFingerprints;
}

export interface DevPolicyDeps {
  env?: NodeJS.ProcessEnv;
  clientsDir?: string;
  domainsDir?: string;
  /** The public API routes as the server registered them (collectPlatformKeyRoutes). */
  platformKeyRoutes?: () => ReadonlyArray<{ route: string; scope: KeyScope }>;
  /** The calls a minute the server's key limiter was built with. */
  keyLimitPerMinute?: number;
}

const customer: AuthenticatedUser = { customerId: "a", tokenId: "policy-studio", role: "customer" };
const reviewer: AuthenticatedUser = { customerId: "r", tokenId: "policy-studio", role: "reviewer" };

/** An intent name no rule names, to show what R1 does with one (deny by default). */
const UNLISTED_INTENT = "policy-studio-unlisted-intent" as Intent;
/** A tool name the registry does not list, to show what R2 does with one. */
const UNLISTED_TOOL = "policyStudioUnlistedTool" as Parameters<typeof evaluateToolAuthority>[1];

export function policyStudioView(
  deps: DevPolicyDeps = {},
  enabled: boolean = true,
): PolicyStudioView {
  const env = deps.env ?? process.env;
  const clientsDir = deps.clientsDir ?? CLIENTS_DIR;
  const domainsDir = deps.domainsDir ?? DOMAINS_DIR;
  const settings = installationSettings(env, clientsDir);
  const pack = domainPack(settings.domain, domainsDir);
  const unlistedTool = evaluateToolAuthority("faq", UNLISTED_TOOL);
  const setting = (env.EUNOMIA_DEV_TOOLS ?? "").trim().toLowerCase();
  // The same test publicKeyLimitPerMinute makes: a value that is not a number, or 0, is the default.
  const limitSet = Boolean(Number(env.EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE));

  const tables: Omit<PolicyStudioView, "ruleSetFingerprints"> = {
    installation: settings.installation,
    domain: settings.domain,
    r1IntentPolicy: {
      rows: [
        ...KNOWN_INTENTS.map((intent) => ({ ...evaluateIntentPolicy(intent), intent })),
        { ...evaluateIntentPolicy(UNLISTED_INTENT), intent: null },
      ],
    },
    r2ToolAuthority: {
      rows: getToolAuthorityRegistry().map((rule) => ({
        tool: rule.tool,
        action: rule.action,
        allowedIntents: [...rule.allowedIntents],
        requiresReviewerApproval: rule.requiresReviewerApproval,
      })),
      unlistedTool: {
        allowed: unlistedTool.allowed,
        reason: unlistedTool.reason.replace(UNLISTED_TOOL, "<name>"),
      },
    },
    r3Roles: {
      actions: Object.entries(ACTION_ROLES).map(([action, rule]) => ({
        action,
        role: rule.role,
        refusal: rule.refusal,
      })),
      records: {
        customerSeesOwn: canSeeRecord(customer, customer.customerId),
        customerSeesOthers: canSeeRecord(customer, "someone-else"),
        reviewerSeesOthers: canSeeRecord(reviewer, "someone-else"),
        customerListIsOwnOnly: listScope(customer) === customer.customerId,
        reviewerListIsEveryone: listScope(reviewer) === null,
      },
      anySignedInRoutes: Object.entries(ANY_SIGNED_IN_ROUTES).map(([route, entry]) => ({
        route,
        kind: entry.kind,
        reason: entry.reason,
        devToolsOnly: entry.devToolsOnly === true,
      })),
    },
    r5DomainPack: {
      intents: [...pack.intents],
      fallbackIntent: pack.fallbackIntent,
      features: {
        goals: pack.features.goals,
        suggestions: pack.features.suggestions,
        builtinFaq: pack.features.builtinFaq === true,
      },
      dataReads: [...(pack.dataReads?.reads ?? [])],
      recordTools: Object.keys(recordTools(pack)),
      writeTools: Object.keys(writeSpecs(pack)),
    },
    r7CardTimeLimits: {
      offerMinutes: OFFER_TTL_MS / 60_000,
      unansweredSendSeconds: STALE_SENDING_MS / 1000,
      retryHours: RETRY_WINDOW_MS / 3_600_000,
    },
    r8PlatformKeys: {
      scopes: [...KEY_SCOPES],
      routes: [...(deps.platformKeyRoutes?.() ?? [])],
      limitPerMinute: deps.keyLimitPerMinute ?? publicKeyLimitPerMinute(env),
      limitFrom: limitSet ? "setting" : "default",
    },
    r9DevTools: {
      enabled,
      setting: setting === "on" || setting === "off" ? setting : null,
      nodeEnvIsProduction: env.NODE_ENV === "production",
      fromEnvironment: devToolsEnabled(env),
      developerRoutes: Object.entries(ANY_SIGNED_IN_ROUTES)
        .filter(([, entry]) => entry.kind === "developer tool" || entry.devToolsOnly === true)
        .map(([route]) => route),
      // Served with the switch on or off: the reviewer-only routes behind the staff page /admin
      // (E09, doc 23, section 3, item 9). Listed so R9 says which routes the switch leaves alone.
      // The reviewer queue and the two decision routes its buttons call joined them on
      // 24 December 2026 (the owner's decision; item 5).
      staffPageRoutes: [
        POLICY_STUDIO_ROUTE,
        SETTINGS_PANEL_ROUTE,
        PARTNERS_PANEL_ROUTE,
        REVIEW_QUEUE_ROUTE,
        APPROVAL_DECISION_ROUTE,
        CHALLENGE_STATUS_ROUTE,
      ],
    },
  };
  return { ...tables, ruleSetFingerprints: ruleSetFingerprints(tables) };
}
