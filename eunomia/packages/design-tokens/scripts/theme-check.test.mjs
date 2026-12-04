import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { checkPlatformTheme, contrast } from "../theme-check.mjs";

const tokens = JSON.parse(await readFile(resolve(import.meta.dirname, "../tokens.json"), "utf8"));

test("contrast is the WCAG ratio: black on white is 21:1, a colour on itself 1:1", () => {
  assert.equal(contrast("#000000", "#ffffff").toFixed(1), "21.0");
  assert.equal(contrast("#2456a6", "#2456a6"), 1);
});

test("the built-in themes pass every contrast pair, so the rules describe the design", () => {
  const result = checkPlatformTheme(tokens, {});
  assert.deepEqual(result.errors, []);
});

test("a platform's colours and corners are applied over the base theme", () => {
  const result = checkPlatformTheme(tokens, {
    themes: {
      classic: {
        color: { accent: "#1f6f43", accentStrong: "#185a36" },
        radius: { control: "4px" },
      },
    },
  });
  assert.equal(result.passed, true, result.errors.join("; "));
  assert.equal(result.themes.classic.color.accent, "#1f6f43");
  assert.equal(result.themes.classic.radius.control, "4px");
  assert.equal(result.themes.classic.color.surface, tokens.themes.classic.color.surface);
});

test("a pale accent under white button text is refused, with the ratio", () => {
  const result = checkPlatformTheme(tokens, {
    themes: { classic: { color: { accent: "#9fd3b4" } } },
  });
  assert.equal(result.passed, false);
  assert.ok(
    result.errors.some((e) => /classic: accentText on accent is \d\.\d\d:1, below 4.5:1/.test(e)),
  );
});

test("anything that is not a known token of the right kind is refused, so no CSS can be injected", () => {
  const result = checkPlatformTheme(tokens, {
    themes: {
      classic: {
        color: { accent: "red; } body { display: none", madeUp: "#ffffff" },
        font: { body: "Arial; background: url(https://example.com/x)" },
        scheme: { colorScheme: "dark" },
      },
      neon: { color: { accent: "#ffffff" } },
    },
  });
  assert.equal(result.passed, false);
  for (const expected of [
    /classic: color\.accent .* is not a valid color value/,
    /classic: color\.madeUp is not a token/,
    /classic: font\.body .* is not a valid font value/,
    /classic: group "scheme" cannot be changed/,
    /theme "neon" does not exist/,
  ])
    assert.ok(
      result.errors.some((e) => expected.test(e)),
      `missing ${expected}`,
    );
  assert.equal(result.themes.classic.color.accent, tokens.themes.classic.color.accent);
});
