/**
 * The partner and key list's view (E09, issue #10; doc 23, section 3,
 * item 4), rendered to HTML as React would show it: every partner with a
 * labelled section, every key's fields with their labels, the granted
 * customers, an empty state that says why, and nothing that can change a key
 * or a grant.
 *
 * The component imports a CSS module, which Node cannot load, so a `.css`
 * handler is added to Node's module loader first, as in SettingsPanel.test.ts.
 */
import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { keyRows, type PartnersView } from "../model/partners-panel";

type Loader = (module: { exports: unknown }, filename: string) => void;
const extensions = (Module as unknown as { _extensions: Record<string, Loader> })._extensions;
extensions[".css"] = (module) => {
  module.exports = new Proxy(
    {},
    { get: (_target, key) => (key === "__esModule" ? undefined : String(key)) },
  );
};
(globalThis as { React?: typeof React }).React = React;

const SAMPLE: PartnersView = {
  publicApi: { on: true },
  partners: [
    {
      partnerId: "harbour-bank",
      legacy: false,
      keys: [],
      customers: [{ customerId: "cust-z", grantedAt: "2026-12-06T09:00:00.000Z" }],
      customerCount: 1,
    },
    {
      partnerId: "tidewell",
      legacy: false,
      keys: [
        {
          keyId: "6f1c2a7e-0000-4000-8000-000000000001",
          name: "Tidewell live",
          scope: "runtime",
          status: "live",
          createdAt: "2026-12-01T09:00:00.000Z",
          expiresAt: null,
          revokedAt: null,
          lastUsedAt: null,
        },
      ],
      customers: [],
      customerCount: 0,
    },
  ],
};

async function render(view: PartnersView): Promise<string> {
  const { PartnersList } = await import("./PartnersPanel");
  return renderToStaticMarkup(createElement(PartnersList, { view }))
    .replaceAll("&#x27;", "'")
    .replaceAll("&quot;", '"');
}

test("every partner has a labelled section, and every key field its label and value", async () => {
  const html = await render(SAMPLE);
  for (const partner of SAMPLE.partners) {
    assert.ok(html.includes(`aria-labelledby="partner-${partner.partnerId}-heading"`));
    assert.ok(html.includes(`id="partner-${partner.partnerId}-heading"`));
    assert.ok(html.includes(`Partner ${partner.partnerId}</h4>`));
  }
  const key = SAMPLE.partners[1]!.keys[0]!;
  for (const row of keyRows(key)) {
    assert.ok(html.includes(`<dt>${row.label}</dt>`), row.label);
    assert.ok(html.includes(`<dd>${row.value}</dd>`), row.id);
  }
  assert.ok(html.includes('aria-label="Platform keys of partner tidewell"'));
  assert.ok(html.includes("No platform key yet: its server cannot call the public API."));
  assert.ok(html.includes('aria-label="Customers partner harbour-bank may act for"'));
  assert.ok(html.includes('<code>"cust-z"</code>, granted 09:00 on 6 Dec 2026 (UTC)'));
  assert.ok(html.includes("No customers granted yet: it may act for no one."));
  assert.match(
    html,
    /23-e09-admin-portal-inventory\.md#13-tenants-partners-customers-and-key-rotation/,
  );
  assert.ok(html.includes("A key's secret and its stored hash are never shown."));
});

test("an empty list says why, as a status message", async () => {
  const none = await render({ publicApi: { on: true }, partners: [] });
  assert.match(none, /<p[^>]*role="status"[^>]*>No partners yet: /);
  const off = await render({ publicApi: { on: false, reason: "no database" }, partners: [] });
  assert.match(off, /role="status"[^>]*>No partners: this server has no public API/);
});

test("read only: nothing on the page can change a key or a grant", async () => {
  const html = await render(SAMPLE);
  for (const tag of ["<button", "<input", "<select", "<textarea", "<form"]) {
    assert.equal(html.includes(tag), false, tag);
  }
});
