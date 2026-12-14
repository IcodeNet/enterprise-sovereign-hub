/**
 * The Policy Studio, read only (E04, issue #5; doc 14, section 5, item 5):
 * today's rules as JSON, for the developer view that shows them.
 *
 * Every value here is read from the code's own tables at the moment of the
 * request, never copied: the intent decisions from evaluateIntentPolicy, the
 * tool registry, the role table, the installation's domain pack, the card
 * time limits, the platform-key scopes and limit, and the developer-tools
 * switch. Change a table and this answer changes with it.
 *
 * It decides nothing and changes nothing: no editing, no suggestions, no
 * scoring. Reviewers only (`policy.view`), and the route exists only while
 * developer tools are on; switched off it is not registered, so everyone
 * gets 404, as with the trace and live-stream routes.
 *
 * The id numbers R1 to R9 are the rule sets of
 * docs/industrialisation/14-e04-policy-inventory.md, section 1.
 */
import type { FastifyInstance } from "fastify";
import { authenticateRequest } from "../auth/auth.js";
import type { AuthenticatedUser } from "../auth/identity.js";
import { ACTION_ROLES, canSeeRecord, listScope, roleCheck } from "../auth/permissions.js";
import { ANY_SIGNED_IN_ROUTES } from "../auth/role-routes.js";
import {
  evaluateIntentPolicy,
  type ApprovalActionType,
  type PolicyActionClass,
  type PolicyRiskTier,
} from "../agent/action-policy.js";
import type { Intent } from "../agent/intent-classifier.js";
import { evaluateToolAuthority, getToolAuthorityRegistry } from "../agent/tool-authority-policy.js";
import { CLIENTS_DIR } from "../dev/labels.js";
import { DOMAINS_DIR, domainPack, installationSettings } from "../domain/domain-pack.js";
import { KNOWN_INTENTS } from "../domain/pack-shape.js";
import { recordTools } from "../domain/records.js";
import { writeSpecs } from "../domain/writes.js";
import { platformKeyScopeOf, publicKeyLimitPerMinute } from "../platform/authenticate.js";
import { KEY_SCOPES, type KeyScope } from "../platform/keys.js";
import { devToolsEnabled } from "../shared/dev-tools.js";
import { OFFER_TTL_MS, RETRY_WINDOW_MS, STALE_SENDING_MS } from "../writes/service.js";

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
    /** True while this route is served; kept so the answer says it in words. */
    enabled: boolean;
    /** EUNOMIA_DEV_TOOLS when it is "on" or "off"; null when unset or any other value (ignored). */
    setting: "on" | "off" | null;
    nodeEnvIsProduction: boolean;
    /** What the environment alone would decide (devToolsEnabled). */
    fromEnvironment: boolean;
    developerRoutes: string[];
  };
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

/**
 * Records each route whose preHandler is a platform-key check, with the scope
 * it asks for. Call before the public API is registered (buildApp does it
 * beside the start-up guards).
 */
export function collectPlatformKeyRoutes(
  app: FastifyInstance,
): ReadonlyArray<{ route: string; scope: KeyScope }> {
  const routes: Array<{ route: string; scope: KeyScope }> = [];
  app.addHook("onRoute", (route) => {
    const steps = route.preHandler
      ? Array.isArray(route.preHandler)
        ? route.preHandler
        : [route.preHandler]
      : [];
    const scope = steps.map(platformKeyScopeOf).find((found) => found !== undefined);
    if (scope === undefined) return;
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    // Fastify's own HEAD beside a GET mirrors it; it is not a route of its own.
    for (const method of methods.filter((name) => name !== "HEAD")) {
      routes.push({ route: `${method} ${route.url}`, scope });
    }
  });
  return routes;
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

  return {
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
      developerRoutes: [
        ...Object.entries(ANY_SIGNED_IN_ROUTES)
          .filter(([, entry]) => entry.kind === "developer tool" || entry.devToolsOnly === true)
          .map(([route]) => route),
        POLICY_STUDIO_ROUTE,
      ],
    },
  };
}

/**
 * Registers GET /v1/dev/policy only while developer tools are on: switched
 * off, the route does not exist (404 for everyone, reviewers included). A
 * signed-in customer is refused 403 by the role check (`policy.view`).
 */
export function registerDevPolicyRoutes(
  app: FastifyInstance,
  enabled: boolean,
  deps: DevPolicyDeps = {},
): void {
  if (!enabled) return;
  app.get(
    "/v1/dev/policy",
    { preHandler: [authenticateRequest, roleCheck("policy.view")] },
    async () => policyStudioView(deps, enabled),
  );
}
