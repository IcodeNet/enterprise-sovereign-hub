import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkPlatformLogo, installationLogo } from "./platform-logo.js";

function clientsWith(logo: string | null): string {
  const root = mkdtempSync(join(tmpdir(), "logo-"));
  const clients = join(root, "clients");
  mkdirSync(join(clients, "acme"), { recursive: true });
  if (logo !== null) writeFileSync(join(clients, "acme", "logo.json"), logo);
  return clients;
}

const env = { EUNOMIA_INSTALLATION: "acme" };
const square = { shape: "rect", x: 0, y: 0, width: 10, height: 10, paint: "ink" };

test("Brookfield's own logo passes and is served without its notes", () => {
  const logo = installationLogo({ EUNOMIA_INSTALLATION: "brookfield" });
  assert.equal(logo.passed, true, logo.errors.join("; "));
  assert.equal(logo.file, "clients/brookfield/logo.json");
  assert.ok((logo.logo?.shapes.length ?? 0) > 0);
  assert.ok(logo.logo?.shapes.some((shape) => shape.paint === "accent"));
  assert.ok(!("_note" in (logo.logo ?? {})));
});

test("no logo file: the built-in mark, nothing to report", () => {
  assert.deepEqual(installationLogo(env, clientsWith(null)), {
    file: null,
    passed: true,
    errors: [],
    logo: null,
  });
  assert.equal(installationLogo({ EUNOMIA_INSTALLATION: "eunomia" }).file, null);
});

test("a file that is not JSON is refused and named", () => {
  const logo = installationLogo(env, clientsWith("{ not json"));
  assert.equal(logo.passed, false);
  assert.equal(logo.logo, null);
  assert.deepEqual(logo.errors, ["clients/acme/logo.json is not valid JSON"]);
});

test("nothing but shapes, numbers and the two theme paints gets through", () => {
  const errors = checkPlatformLogo({
    viewBox: [0, 0, 96, 96],
    shapes: [
      { ...square, fill: "red" },
      { ...square, paint: "#ff0000" },
      { shape: "image", href: "https://example.com/x.png", paint: "ink" },
      { shape: "path", d: 'M0 0" onload="alert(1)', paint: "ink" },
      { shape: "path", d: "M0 0 L10 10 url(#x)", paint: "accent" },
      { shape: "circle", cx: "5", cy: 5, r: 5, paint: "ink" },
    ],
    style: "fill: red",
  });
  assert.deepEqual(errors, [
    'unknown field "style"',
    'shape 1: unknown field "fill"',
    'shape 2: paint must be "ink" or "accent"',
    "shape 3: shape must be rect, circle or path",
    "shape 4: d must be path commands and numbers only, at most 2000 characters",
    "shape 5: d must be path commands and numbers only, at most 2000 characters",
    "shape 6: cx must be a number",
  ]);
});

test("the frame and the list are checked too", () => {
  assert.deepEqual(checkPlatformLogo({ viewBox: [0, 0, 0, 96], shapes: [] }), [
    "viewBox must be four numbers, with a positive width and height",
    "shapes must list at least one shape",
  ]);
  assert.deepEqual(
    checkPlatformLogo({
      viewBox: [0, 0, 96, 96],
      shapes: Array.from({ length: 33 }, () => square),
    }),
    ["at most 32 shapes (found 33)"],
  );
  assert.deepEqual(
    checkPlatformLogo({ _note: "fine", viewBox: [0, 0, 96, 96], shapes: [square] }),
    [],
  );
});
