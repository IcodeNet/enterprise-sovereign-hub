/**
 * The Settings panel's values view (E09, issue #10; doc 23, section 3,
 * item 3), rendered to HTML as React would show it: every setting appears
 * with its label and explanation, and the page offers nothing to change.
 *
 * The component imports a CSS module, which Node cannot load, so a `.css`
 * handler is added to Node's module loader first, as in PolicyStudio.test.ts.
 */
import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { settingsRows, type SettingsView } from "../model/settings-panel";

type Loader = (module: { exports: unknown }, filename: string) => void;
const extensions = (Module as unknown as { _extensions: Record<string, Loader> })._extensions;
extensions[".css"] = (module) => {
  module.exports = new Proxy(
    {},
    { get: (_target, key) => (key === "__esModule" ? undefined : String(key)) },
  );
};
(globalThis as { React?: typeof React }).React = React;

const SAMPLE_SETTINGS: SettingsView = {
  database: { configured: true },
  strictAudit: {
    outcomes: ["policy_denied"],
    allowed: ["input_blocked", "policy_misconfiguration", "policy_denied"],
  },
  rateLimits: { customerTurnsPerMinute: 30, platformKeyCallsPerMinute: 600 },
  spendGuard: { on: true, monthlyCeilingGbp: 3 },
  sharedState: {
    rateLimits: "postgres",
    breakers: "postgres",
    idempotentReplies: "memory",
    inboundReplayGuard: "postgres",
  },
  quotaBreakers: {
    listed: true,
    open: [{ name: "compose:gpt-4o-mini", closesAt: "2026-12-16T14:05:00.000Z" }],
  },
  allowedOrigins: { count: 2 },
  build: { release: "dev" },
};

async function render(): Promise<string> {
  const { SettingsList } = await import("./SettingsPanel");
  return renderToStaticMarkup(createElement(SettingsList, { view: SAMPLE_SETTINGS }))
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"');
}

test("every setting is shown with its label, value and explanation", async () => {
  const html = await render();
  for (const row of settingsRows(SAMPLE_SETTINGS)) {
    assert.ok(html.includes(`data-testid="setting-${row.id}"`), row.id);
    assert.ok(html.includes(`<dt>${row.label}</dt>`), row.label);
    assert.ok(html.includes(row.explanation.replaceAll("&", "&amp;")), row.id);
  }
  assert.match(html, /23-e09-admin-portal-inventory\.md#15-settings-an-administrator-would-need/);
  assert.match(
    html,
    /<a href="[^"]*docs\/runbooks\/model-quota-breaker\.md"[^>]*>Runbook: model quota breaker<\/a>/,
  );
});

test("read only: nothing on the page can change a setting", async () => {
  const html = await render();
  for (const tag of ["<button", "<input", "<select", "<textarea", "<form"]) {
    assert.equal(html.includes(tag), false, tag);
  }
});
