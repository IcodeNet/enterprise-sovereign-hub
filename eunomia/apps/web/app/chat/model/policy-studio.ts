/**
 * The Policy Studio's data (GET /v1/dev/policy, E04, issue #5) and the plain
 * words it is shown in. Read only: it shows today's rules as the server's
 * own tables give them, and changes nothing.
 *
 * Every id the page shows (an intent, a tool, an action, a scope) is given
 * its meaning here, or a pointer to where it is defined when this file does
 * not know it yet. R1 to R9 are the rule sets of the E04 inventory (doc 14).
 */

export type IntentDecisionRow = {
  intent: string | null;
  allowed: boolean;
  reason: string;
  riskTier: "low" | "medium" | "high";
  actionClass: "read" | "advice" | "sensitive";
  requiresReviewerApproval: boolean;
  approvalActionType: string | null;
};

export type PolicyStudioView = {
  installation: string;
  domain: string;
  r1IntentPolicy: { rows: IntentDecisionRow[] };
  r2ToolAuthority: {
    rows: Array<{
      tool: string;
      action: string;
      allowedIntents: string[];
      requiresReviewerApproval: boolean;
    }>;
    unlistedTool: { allowed: boolean; reason: string };
  };
  r3Roles: {
    actions: Array<{ action: string; role: "customer" | "reviewer"; refusal: string }>;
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
    intents: string[];
    fallbackIntent: string | null;
    features: { goals: boolean; suggestions: string; builtinFaq: boolean };
    dataReads: string[];
    recordTools: string[];
    writeTools: string[];
  };
  r7CardTimeLimits: { offerMinutes: number; unansweredSendSeconds: number; retryHours: number };
  r8PlatformKeys: {
    scopes: string[];
    routes: Array<{ route: string; scope: string }>;
    limitPerMinute: number;
    limitFrom: "setting" | "default";
  };
  r9DevTools: {
    enabled: boolean;
    setting: "on" | "off" | null;
    nodeEnvIsProduction: boolean;
    fromEnvironment: boolean;
    developerRoutes: string[];
    /**
     * The staff page's reviewer-only routes (`/admin`), served with the switch
     * on or off (doc 23, section 3, item 9). Absent from an API older than that.
     */
    staffPageRoutes?: string[];
  };
  /** A short fingerprint of each rule set's table (doc 14, section 5, item 2), by id. */
  ruleSetFingerprints: Record<"R1" | "R2" | "R3" | "R5" | "R7" | "R8", string>;
};

/** The inventory these rule sets are numbered in; each section links to its part. */
export const POLICY_INVENTORY_URL =
  "https://github.com/IcodeNet/enterprise-sovereign-hub/blob/industrialisation/eunomia/eunomia/docs/industrialisation/14-e04-policy-inventory.md";

/** A link to one rule set's section of the inventory (GitHub's heading anchors). */
export const RULE_SET_LINKS = {
  r1: `${POLICY_INVENTORY_URL}#r1-intent-policy`,
  r2: `${POLICY_INVENTORY_URL}#r2-tool-authority`,
  r3: `${POLICY_INVENTORY_URL}#r3-and-r4-roles-and-sign-in`,
  r5: `${POLICY_INVENTORY_URL}#r5-domain-packs`,
  r7: `${POLICY_INVENTORY_URL}#r7-confirmation-cards`,
  r8: `${POLICY_INVENTORY_URL}#r8-platform-keys`,
  r9: `${POLICY_INVENTORY_URL}#r9-developer-tools`,
  fingerprints: `${POLICY_INVENTORY_URL}#rule-set-fingerprints-14-december-2026`,
} as const;

/** What a customer's message is asking for, by intent id (the Intent type in the API). */
const INTENT_MEANING: Record<string, string> = {
  about: "asks who the assistant is and what it can do",
  advice: "asks what they personally should do with their money",
  balance: "asks to see their own balance",
  coverage: "asks how much of their money is protected",
  products: "asks about the products on offer",
  record: "asks for their own record on the platform's system (a council tax balance)",
  write: "asks for a change to their account (giving notice, reporting a missed bin)",
  faq: "asks a general question the help articles answer",
  portfolio: "asks how they might spread money across products",
  simulation: "asks for a projection of their savings",
  unknown: "could not be understood",
};

/** What each tool does, by tool id (the tool authority registry). */
const TOOL_MEANING: Record<string, string> = {
  getAccountDetails: "reads the customer's balances",
  getInterestHistory: "reads the customer's interest history",
  getAccessTimeline: "reads when the customer's money becomes available",
  getFscsCoverage:
    "reads the customer's deposit protection (the Financial Services Compensation Scheme)",
  getAvailableProducts: "reads the product list",
  compareProducts: "compares products, and the customer's own holdings",
  searchFaq: "searches the help articles",
  getPortfolioOptimisation: "works out an illustrative spread across products",
  getCouncilTaxBalance: "reads the resident's council tax balance from the council's system",
  getBinDay: "reads the resident's bin collection day from the council's system",
  giveNotice: "gives notice to withdraw from a savings account, after the customer confirms",
  reportMissedBin: "reports a missed bin collection, after the resident confirms",
};

/** What each role-limited action is, by action id (ACTION_ROLES in the API). */
const ACTION_MEANING: Record<string, string> = {
  "approval.decide": "approve or reject a request that needs a reviewer's sign-off",
  "challenge.setStatus": "move a customer's dispute of a reply to a new status",
  "policy.view": "read today's rules in this Policy Studio",
  "write.confirm": "confirm a change to the customer's own account on its card",
};

/** What each data read brings in from the platform's own system, by id (the pack's dataReads). */
const DATA_READ_MEANING: Record<string, string> = {
  listAccounts: "the customer's accounts",
  listProducts: "the product list",
  listRecentCollections: "recent bin collections, for the missed-bin card",
};

/** What each platform-key scope may call. */
const SCOPE_MEANING: Record<string, string> = {
  runtime: "the conversation and confirmation routes a partner's system uses while running",
  config: "setting-up routes (none exist yet)",
};

const APPROVAL_MEANING: Record<string, string> = {
  portfolio_spread: "a reviewer approves showing an illustrative spread",
  run_projection_simulation: "a reviewer approves running a projection (no real tool yet)",
};

/** Shown for an id this page has no words for: where to look it up instead. */
export const UNDESCRIBED = "not described on this page yet; see the inventory";

const meaningOf = (table: Record<string, string>, id: string) =>
  Object.hasOwn(table, id) ? table[id] : UNDESCRIBED;

export const intentMeaning = (intent: string) => meaningOf(INTENT_MEANING, intent);
export const toolMeaning = (tool: string) => meaningOf(TOOL_MEANING, tool);
export const actionMeaning = (action: string) => meaningOf(ACTION_MEANING, action);
export const dataReadMeaning = (read: string) => meaningOf(DATA_READ_MEANING, read);
export const scopeMeaning = (scope: string) => meaningOf(SCOPE_MEANING, scope);

/** "balance (asks to see their own balance)". */
export const intentLabel = (intent: string) => `${intent} (${intentMeaning(intent)})`;

const RISK_WORDS = { low: "low risk", medium: "medium risk", high: "high risk" } as const;
const CLASS_WORDS = {
  read: "reads information",
  advice: "touches on advice",
  sensitive: "is sensitive",
} as const;

/** One R1 row in words: what happens to a message with this intent. */
export function intentDecisionLine(row: IntentDecisionRow): string {
  const who = row.intent === null ? "Any other intent" : intentLabel(row.intent);
  const decision = !row.allowed
    ? `refused: ${row.reason}`
    : row.requiresReviewerApproval
      ? `allowed after a reviewer approves${row.approvalActionType ? ` (${row.approvalActionType}: ${meaningOf(APPROVAL_MEANING, row.approvalActionType)})` : ""}`
      : "allowed";
  return `${who}: ${decision}. Recorded as ${RISK_WORDS[row.riskTier]}; ${CLASS_WORDS[row.actionClass]}.`;
}

/** One R2 row in words: the tool, what it does, and which intents may run it. */
export function toolAuthorityLine(
  row: PolicyStudioView["r2ToolAuthority"]["rows"][number],
): string {
  const intents = row.allowedIntents.length > 0 ? row.allowedIntents.join(", ") : "no intent";
  return `${row.tool} ${toolMeaning(row.tool)}. Only for: ${intents}.`;
}

/** One R3 action in words. */
export function roleActionLine(row: PolicyStudioView["r3Roles"]["actions"][number]): string {
  const other = row.role === "reviewer" ? "a customer" : "a reviewer";
  return `${row.action}: ${actionMeaning(row.action)}. Only a ${row.role}; ${other} is refused ("${row.refusal}").`;
}

/** How many routes open to any signed-in person exist only while developer tools are on. */
export function devToolRouteCount(
  routes: PolicyStudioView["r3Roles"]["anySignedInRoutes"],
): number {
  return routes.filter((row) => row.kind === "developer tool" || row.devToolsOnly).length;
}

/** Who sees whose records (R3), in two sentences. */
export function recordsLine(records: PolicyStudioView["r3Roles"]["records"]): string {
  const customer =
    records.customerSeesOwn && !records.customerSeesOthers && records.customerListIsOwnOnly
      ? "A customer sees only their own records."
      : "A customer's view of records is not limited to their own.";
  const reviewer =
    records.reviewerSeesOthers && records.reviewerListIsEveryone
      ? "A reviewer sees everyone's."
      : "A reviewer does not see everyone's.";
  return `${customer} ${reviewer}`;
}

/** Where a question outside the pack goes (R5). */
export function fallbackLine(pack: PolicyStudioView["r5DomainPack"]): string {
  return pack.fallbackIntent === null
    ? "A question outside this list is treated as unknown, which is refused."
    : `A question outside this list goes to ${intentLabel(pack.fallbackIntent)}.`;
}

/** The card time limits (R7) in words. */
export function cardLimitLines(limits: PolicyStudioView["r7CardTimeLimits"]): string[] {
  return [
    `A card can be confirmed for ${limits.offerMinutes} minutes; after that it expires and nothing is sent.`,
    `A change sent with no answer after ${limits.unansweredSendSeconds} seconds reads as unconfirmed, never done.`,
    `An unconfirmed change may be sent again, exactly as it was, for ${limits.retryHours} hours.`,
  ];
}

/** The key limit (R8) in words, saying where it came from. */
export function keyLimitLine(keys: PolicyStudioView["r8PlatformKeys"]): string {
  const from =
    keys.limitFrom === "setting"
      ? "set by EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE"
      : "the default; EUNOMIA_PUBLIC_KEY_LIMIT_PER_MINUTE is not set";
  return `Each key may make ${keys.limitPerMinute} calls a minute (${from}); over it, the answer is 429 (too many requests).`;
}

/** The developer-tools switch (R9) in words: whether it is on, and what decided it. */
export function devToolsLine(tools: PolicyStudioView["r9DevTools"]): string {
  const state = tools.enabled ? "On" : "Off";
  const why =
    tools.setting !== null
      ? `EUNOMIA_DEV_TOOLS is "${tools.setting}"`
      : tools.nodeEnvIsProduction
        ? "EUNOMIA_DEV_TOOLS is not set, and NODE_ENV is production (off by default there)"
        : "EUNOMIA_DEV_TOOLS is not set, and NODE_ENV is not production (on by default)";
  const staff = tools.staffPageRoutes?.length
    ? ` The staff page's ${tools.staffPageRoutes.length} reviewer-only routes are served with developer tools on or off.`
    : "";
  return `${state}: ${why}. ${tools.developerRoutes.length} routes exist only while it is on.${staff}`;
}

/** What each fingerprinted rule set is, in the words its heading uses on this page. */
const RULE_SET_TITLES: Record<keyof PolicyStudioView["ruleSetFingerprints"], string> = {
  R1: "what each kind of question may do",
  R2: "which question may run which tool",
  R3: "who may do what",
  R5: "what this domain offers",
  R7: "confirmation cards' time limits",
  R8: "partner systems' keys (their kinds and the limit a minute)",
};

/** What a fingerprint is, said once above the list of them. */
export const FINGERPRINT_EXPLANATION =
  "A fingerprint is a short code worked out from a rule set's table (the first 12 characters of " +
  "its SHA-256 hash). The same rules always give the same code, and any change to a rule gives " +
  "a new one, so it works as that rule set's version. Each answer's trace records these codes, " +
  "so a past decision can be matched to the rules that made it.";

/**
 * One line per fingerprinted rule set: the rule set, e.g. "R1 (what each kind
 * of question may do)", and its fingerprint, e.g. "d81ac5ff6503".
 */
export function fingerprintLines(
  fingerprints: PolicyStudioView["ruleSetFingerprints"],
): Array<{ ruleSet: string; fingerprint: string }> {
  return (Object.keys(RULE_SET_TITLES) as Array<keyof typeof RULE_SET_TITLES>).map((id) => ({
    ruleSet: `${id} (${RULE_SET_TITLES[id]})`,
    fingerprint: fingerprints[id] ?? "not given by the server",
  }));
}

/** The sentence shown when the rules could not be read; a 403 means the signed-in person is not a reviewer. */
export function policyErrorMessage(status: number): string {
  if (status === 403)
    return "The Policy Studio is for reviewers: sign in with a reviewer profile to read today's rules.";
  if (status === 404)
    return "The Policy Studio is not served by this server (its API is older than the staff page).";
  return `Today's rules could not be read (HTTP ${status}).`;
}
