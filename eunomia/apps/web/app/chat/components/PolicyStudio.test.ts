/**
 * The Policy Studio's rules view (E04, issue #5), rendered to HTML as React
 * would show it: every rule set appears, every id carries its meaning, and the
 * page offers nothing to change.
 *
 * The component imports a CSS module, which Node cannot load. This package's
 * files run as CommonJS under tsx, so a `.css` handler is added to Node's
 * module loader before the component is imported: every class name is its
 * own key.
 */
import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UNDESCRIBED, type PolicyStudioView } from "../model/policy-studio";

type Loader = (module: { exports: unknown }, filename: string) => void;
const extensions = (Module as unknown as { _extensions: Record<string, Loader> })._extensions;
extensions[".css"] = (module) => {
  // Not an ES module, so the default import is this object itself.
  module.exports = new Proxy(
    {},
    { get: (_target, key) => (key === "__esModule" ? undefined : String(key)) },
  );
};
// tsx compiles the component's JSX to React.createElement (the classic form, as
// the app's tsconfig leaves JSX to Next.js), so React must be in scope.
(globalThis as { React?: typeof React }).React = React;

const view: PolicyStudioView = {
  installation: "eunomia",
  domain: "savings",
  r1IntentPolicy: {
    rows: [
      {
        intent: "balance",
        allowed: true,
        reason: "intent allowed by policy matrix",
        riskTier: "low",
        actionClass: "read",
        requiresReviewerApproval: false,
        approvalActionType: null,
      },
      {
        intent: "portfolio",
        allowed: true,
        reason: "intent allowed but requires reviewer approval checkpoint",
        riskTier: "medium",
        actionClass: "advice",
        requiresReviewerApproval: true,
        approvalActionType: "portfolio_spread",
      },
      {
        intent: "advice",
        allowed: false,
        reason: "personal advice is outside Eunomia's permissions (safety floor)",
        riskTier: "high",
        actionClass: "advice",
        requiresReviewerApproval: false,
        approvalActionType: null,
      },
      {
        intent: null,
        allowed: false,
        reason: "intent is outside the policy matrix",
        riskTier: "high",
        actionClass: "sensitive",
        requiresReviewerApproval: false,
        approvalActionType: null,
      },
    ],
  },
  r2ToolAuthority: {
    rows: [
      {
        tool: "getAccountDetails",
        action: "read_customer_account_balances",
        allowedIntents: ["balance"],
        requiresReviewerApproval: false,
      },
      {
        tool: "brandNewTool",
        action: "something_new",
        allowedIntents: [],
        requiresReviewerApproval: false,
      },
    ],
    unlistedTool: { allowed: false, reason: "tool <name> is not in the authority registry" },
  },
  r3Roles: {
    actions: [
      { action: "policy.view", role: "reviewer", refusal: "reviewer role required" },
      {
        action: "write.confirm",
        role: "customer",
        refusal: "only the customer can confirm their own request",
      },
    ],
    records: {
      customerSeesOwn: true,
      customerSeesOthers: false,
      reviewerSeesOthers: true,
      customerListIsOwnOnly: true,
      reviewerListIsEveryone: true,
    },
    anySignedInRoutes: [
      {
        route: "POST /v1/chat",
        kind: "signed-in",
        reason: "one chat turn for the signed-in person",
        devToolsOnly: false,
      },
      {
        route: "GET /v1/traces/:traceId",
        kind: "signed-in",
        reason: "the record of one turn",
        devToolsOnly: true,
      },
    ],
  },
  r5DomainPack: {
    intents: ["balance", "advice", "unknown"],
    fallbackIntent: null,
    features: { goals: true, suggestions: "agent", builtinFaq: true },
    dataReads: ["listAccounts", "listProducts"],
    recordTools: [],
    writeTools: ["giveNotice"],
  },
  r7CardTimeLimits: { offerMinutes: 15, unansweredSendSeconds: 30, retryHours: 24 },
  r8PlatformKeys: {
    scopes: ["runtime", "config"],
    routes: [{ route: "POST /public/v1/conversations", scope: "runtime" }],
    limitPerMinute: 600,
    limitFrom: "default",
  },
  r9DevTools: {
    enabled: true,
    setting: null,
    nodeEnvIsProduction: false,
    fromEnvironment: true,
    developerRoutes: ["GET /v1/dev/policy"],
  },
  ruleSetFingerprints: {
    R1: "d81ac5ff6503",
    R2: "47717bd13e1d",
    R3: "d5e25ac28c8b",
    R5: "a66028247a64",
    R7: "bf409a1870d6",
    R8: "4f7e14d69ced",
  },
};

async function render(): Promise<string> {
  const { PolicyStudioRules } = await import("./PolicyStudio");
  return renderToStaticMarkup(createElement(PolicyStudioRules, { view }))
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

test("every rule set is shown, each heading linked to its section of the inventory", async () => {
  const html = await render();
  for (const id of ["r1", "r2", "r3", "r5", "r7", "r8", "r9"]) {
    assert.match(html, new RegExp(`data-testid="policy-${id}"`), id);
    assert.match(html, new RegExp(`14-e04-policy-inventory.md#${id}-`), `${id} link`);
  }
});

test("ids carry their meaning in plain words", async () => {
  const html = await render();
  assert.match(html, /balance \(asks to see their own balance\): allowed\. Recorded as low risk/);
  assert.match(html, /portfolio_spread: a reviewer approves showing an illustrative spread/);
  assert.match(html, /advice \(asks what they personally should do with their money\): refused/);
  assert.match(
    html,
    /may use:(<!-- -->)? ?2(<!-- -->)?, of which(<!-- -->)? ?1(<!-- -->)? exist only while developer tools/,
  );
  assert.match(
    html,
    /traces\/:traceId<\/code> \(signed-in(<!-- -->)?, only while developer tools are on/,
  );
  assert.match(html, /Any other intent: refused: intent is outside the policy matrix/);
  assert.match(html, /getAccountDetails reads the customer's balances\. Only for: balance\./);
  assert.match(html, /policy\.view: read today's rules in this Policy Studio\. Only a reviewer/);
  assert.match(html, /listAccounts \(the customer's accounts\)/);
  assert.match(html, /giveNotice: gives notice to withdraw/);
  assert.match(html, /A runtime key \(the conversation and confirmation routes/);
  assert.match(html, /A config key \(setting-up routes \(none exist yet\)\) may call 0 routes\./);
  assert.match(html, /A card can be confirmed for 15 minutes/);
  assert.match(html, /600 calls a minute \(the default/);
  assert.match(html, /On: EUNOMIA_DEV_TOOLS is not set, and NODE_ENV is not production/);
});

test("each rule set's fingerprint is shown on its own line, after a plain-English explanation", async () => {
  const html = await render();
  assert.match(html, /A fingerprint is a short code worked out from a rule set's table/);
  assert.match(html, /14-e04-policy-inventory\.md#rule-set-fingerprints-14-december-2026/);
  const list = html.slice(html.indexOf('data-testid="policy-fingerprints"'));
  for (const [ruleSet, fingerprint] of [
    ["R1 (what each kind of question may do)", "d81ac5ff6503"],
    ["R2 (which question may run which tool)", "47717bd13e1d"],
    ["R3 (who may do what)", "d5e25ac28c8b"],
    ["R5 (what this domain offers)", "a66028247a64"],
    ["R7 (confirmation cards' time limits)", "bf409a1870d6"],
    ["R8 (partner systems' keys (their kinds and the limit a minute))", "4f7e14d69ced"],
  ]) {
    assert.ok(list.includes(`<li>${ruleSet}: <code>${fingerprint}</code></li>`), ruleSet);
  }
});

test("an id the page has no words for points to the inventory instead of showing a bare name", async () => {
  const html = await render();
  assert.ok(html.includes(`brandNewTool ${UNDESCRIBED}. Only for: no intent.`));
});

test("read only: nothing on the page can change a rule", async () => {
  const html = await render();
  for (const tag of ["<button", "<input", "<select", "<textarea", "<form"]) {
    assert.equal(html.includes(tag), false, tag);
  }
});
