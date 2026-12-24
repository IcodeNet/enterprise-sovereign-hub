/**
 * The "Staff only" section of /admin, rendered to HTML as React would show
 * it: a heading, the reason in words, a sign-in link or a labelled token
 * field, and no staff data. The CSS module is loaded as in PolicyStudio.test.ts.
 */
import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

type Loader = (module: { exports: unknown }, filename: string) => void;
const extensions = (Module as unknown as { _extensions: Record<string, Loader> })._extensions;
extensions[".css"] = (module) => {
  module.exports = new Proxy(
    {},
    { get: (_target, key) => (key === "__esModule" ? undefined : String(key)) },
  );
};
(globalThis as { React?: typeof React }).React = React;

import type { AdminAccess } from "../model/admin-access";

async function render(access: AdminAccess): Promise<string> {
  const { StaffOnlyNotice } = await import("./StaffOnlyNotice");
  return renderToStaticMarkup(
    createElement(StaffOnlyNotice, {
      access,
      signInHref: "/api/auth/sign-in?returnTo=%2Fadmin",
      onToken: () => undefined,
    }),
  );
}

test("a customer sees 'Staff only' and a way back, and no panel", async () => {
  const html = await render({ kind: "not-staff" });
  assert.match(html, /<h2[^>]*>Staff only<\/h2>/);
  assert.match(html, /this page is for staff only/);
  assert.match(html, /href="\/chat"/);
  for (const panel of ["policy-studio", "settings-panel", "partners-panel", "installation-panel"]) {
    assert.equal(html.includes(panel), false, panel);
  }
});

test("signed out with sign-in on: a sign-in link back to this page, no token field", async () => {
  const html = await render({ kind: "signed-out" });
  assert.match(html, /href="\/api\/auth\/sign-in\?returnTo=%2Fadmin"/);
  assert.equal(html.includes("<input"), false);
});

test("sign-in off: a labelled password field for the staff token", async () => {
  const html = await render({ kind: "needs-token", rejected: true });
  assert.match(html, /<label[^>]*for="admin-staff-token"[^>]*>Staff token<\/label>/);
  assert.match(html, /<input[^>]*id="admin-staff-token"[^>]*type="password"/);
  assert.match(html, /aria-describedby="admin-staff-token-help"/);
  assert.match(html, /That token was not accepted/);
});
