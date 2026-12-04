import assert from "node:assert/strict";
import test from "node:test";
import { drawableShapes, logoIconHref, type PlatformLogo } from "./platform-logo";
import { themeCss } from "./theme";

test("the platform's theme becomes CSS that outranks the base theme, default theme included", () => {
  const css = themeCss({
    defaultTheme: "classic",
    themes: ["classic", "teal"],
    overrides: {
      classic: { "--eunomia-color-accent": "#1f6f43", "--eunomia-radius-control": "6px" },
      teal: { "--eunomia-color-accent": "#6fdccf" },
    },
  });
  assert.equal(
    css,
    ':root:not([data-theme]),\n:root[data-theme="classic"] {\n  --eunomia-color-accent: #1f6f43;\n  --eunomia-radius-control: 6px;\n}\n' +
      ':root[data-theme="teal"] {\n  --eunomia-color-accent: #6fdccf;\n}\n',
  );
});

test("no overrides, no CSS; anything that is not a token variable and a plain value is dropped", () => {
  assert.equal(themeCss({ defaultTheme: "classic", themes: ["classic"], overrides: {} }), "");
  assert.equal(
    themeCss({
      defaultTheme: "classic",
      themes: ["classic"],
      overrides: {
        classic: { "--eunomia-color-accent": "red;}body{display:none", color: "#000000" },
        'x"]{}': { "--eunomia-color-accent": "#000000" },
      },
    }),
    "",
  );
});

test("only known shapes with numbers, or path commands, are drawn", () => {
  const logo = {
    viewBox: [0, 0, 96, 96],
    shapes: [
      { shape: "rect", x: 0, y: 0, width: 10, height: 10, paint: "ink" },
      { shape: "path", d: "M0 0 L10 10 Z", paint: "accent" },
      { shape: "path", d: 'M0 0" onload="alert(1)', paint: "ink" },
      { shape: "image", href: "x.png", paint: "ink" },
      { shape: "circle", cx: "5", cy: 5, r: 5, paint: "ink" },
      { shape: "circle", cx: 5, cy: 5, r: 5, paint: "red" },
    ],
  } as unknown as PlatformLogo;
  assert.deepEqual(
    drawableShapes(logo).map((shape) => shape.shape),
    ["rect", "path"],
  );
});

test("the tab icon is the platform's mark in its own logo colours, and draws nothing else", () => {
  const theme = {
    defaultTheme: "classic",
    themes: ["classic"],
    overrides: { classic: { "--eunomia-color-logo-accent": "#3f8f62" } },
  };
  const logo = {
    viewBox: [0, 0, 96, 96],
    shapes: [
      { shape: "rect", x: 0, y: 0, width: 10, height: 10, paint: "ink" },
      { shape: "path", d: "M0 0 L10 10 Z", paint: "accent" },
      { shape: "image", href: "https://example.test/x.png", paint: "ink" },
    ],
  } as unknown as PlatformLogo;
  const href = logoIconHref(logo, theme) ?? "";
  assert.ok(href.startsWith("data:image/svg+xml,"));
  const svg = decodeURIComponent(href.slice("data:image/svg+xml,".length));
  assert.match(svg, /<rect [^>]*fill="#1d1f22"/, "ink not overridden: the base theme's");
  assert.match(svg, /<path d="M0 0 L10 10 Z" fill="#3f8f62"/);
  assert.doesNotMatch(svg, /image|example\.test/);
  assert.equal(logoIconHref({ viewBox: [0, 0, 1, 1], shapes: [] }, theme), null);
});
