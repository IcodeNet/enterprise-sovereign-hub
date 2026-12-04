/**
 * A platform's theme (white-label, owner 2026-11-06): the base theme's tokens
 * with the platform's overrides, refused when a value could break the page
 * (not a colour, a size or a font list) or when a colour pair a reader
 * depends on falls below WCAG contrast. The rules are the ones tokens.json
 * states in words (meta.contrastRules), now computed.
 */

/** WCAG 2 relative luminance of "#rgb", "#rrggbb" or "#rrggbbaa" (alpha ignored). */
export function luminance(hex) {
  let h = hex.replace("#", "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const BACKGROUNDS = ["canvas", "surface", "surfaceRaised", "surfaceMuted"];

/** [text, background, minimum ratio]: every pair a reader relies on. */
export const CONTRAST_PAIRS = [
  ...["textPrimary", "textMuted"].flatMap((text) => BACKGROUNDS.map((bg) => [text, bg, 4.5])),
  // The accent is also text: links and the tagline.
  ["accent", "surface", 4.5],
  ["accentText", "accent", 4.5],
  ["accentText", "accentStrong", 4.5],
  ["accentSoftText", "accentSoft", 4.5],
  ["successText", "successSoft", 4.5],
  ["warningText", "warningSoft", 4.5],
  ["dangerText", "dangerSoft", 4.5],
  ["codeText", "codeSurface", 4.5],
  // Not body text: a focus ring and a chart bar need 3:1 (WCAG non-text contrast).
  ["focusRing", "surface", 3],
  ["chartBar", "surfaceRaised", 3],
];

const VALUE_RULES = {
  color: /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i,
  radius: /^\d{1,4}(?:\.\d+)?(?:px|rem)$/,
  control: /^\d{1,3}(?:\.\d+)?(?:px|rem)$/,
  // Font names, quotes, commas, spaces, numbers: never ";", "{", "}", "<" or "url(".
  font: /^[A-Za-z0-9 ,"'.-]{1,200}$/,
};

/**
 * Check a platform's overrides against the base tokens: shape and values
 * first (only known themes, groups and keys; each value of its kind), then
 * contrast on the merged result. Returns the merged themes and every error.
 */
export function checkPlatformTheme(tokens, overrides) {
  const errors = [];
  const themes = structuredClone(tokens.themes);
  for (const [themeName, groups] of Object.entries(overrides?.themes ?? {})) {
    const base = themes[themeName];
    if (!base) {
      errors.push(`theme "${themeName}" does not exist (${Object.keys(themes).join(", ")})`);
      continue;
    }
    for (const [group, values] of Object.entries(groups ?? {})) {
      const rule = VALUE_RULES[group];
      if (!rule || typeof values !== "object") {
        errors.push(`${themeName}: group "${group}" cannot be changed by a platform`);
        continue;
      }
      for (const [key, value] of Object.entries(values)) {
        if (!(key in base[group])) errors.push(`${themeName}: ${group}.${key} is not a token`);
        else if (typeof value !== "string" || !rule.test(value))
          errors.push(`${themeName}: ${group}.${key} "${value}" is not a valid ${group} value`);
        else base[group][key] = value;
      }
    }
  }
  for (const [themeName, theme] of Object.entries(themes)) {
    for (const [text, bg, minimum] of CONTRAST_PAIRS) {
      const ratio = contrast(theme.color[text], theme.color[bg]);
      if (ratio < minimum)
        errors.push(`${themeName}: ${text} on ${bg} is ${ratio.toFixed(2)}:1, below ${minimum}:1`);
    }
  }
  return { passed: errors.length === 0, errors, themes };
}
