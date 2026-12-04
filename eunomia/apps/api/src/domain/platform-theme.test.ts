import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installationTheme } from "./platform-theme.js";

function clientsWith(theme: string | null): string {
  const root = mkdtempSync(join(tmpdir(), "theme-"));
  const clients = join(root, "clients");
  mkdirSync(join(clients, "acme"), { recursive: true });
  if (theme !== null) writeFileSync(join(clients, "acme", "theme.json"), theme);
  return clients;
}

const env = { EUNOMIA_INSTALLATION: "acme" };

test("Brookfield's own theme passes and is served as CSS variables", () => {
  const theme = installationTheme({ EUNOMIA_INSTALLATION: "brookfield" });
  assert.equal(theme.passed, true, theme.errors.join("; "));
  assert.equal(theme.overrides.classic?.["--eunomia-color-accent"], "#1f6f43");
  assert.equal(theme.overrides.classic?.["--eunomia-radius-control"], "6px");
  assert.equal(theme.defaultTheme, "classic");
  // It styled classic only, so teal, still in the base brand's colours, is not offered.
  assert.deepEqual(theme.themes, ["classic"]);
});

test("no theme file: the base theme, nothing to report", () => {
  assert.deepEqual(installationTheme(env, clientsWith(null)), {
    file: null,
    passed: true,
    errors: [],
    overrides: {},
    defaultTheme: "classic",
    themes: ["classic", "teal"],
  });
});

test("a theme that fails its check is not applied, and says why", () => {
  const theme = installationTheme(
    env,
    clientsWith(JSON.stringify({ themes: { classic: { color: { accent: "#9fd3b4" } } } })),
  );
  assert.equal(theme.passed, false);
  assert.deepEqual(theme.overrides, {});
  assert.match(theme.errors.join("; "), /accentText on accent is .* below 4\.5:1/);
});

test("a file that is not JSON fails closed", () => {
  const theme = installationTheme(env, clientsWith("{ not json"));
  assert.equal(theme.passed, false);
  assert.deepEqual(theme.overrides, {});
  assert.match(theme.errors[0]!, /clients\/acme\/theme\.json is not valid JSON/);
});
