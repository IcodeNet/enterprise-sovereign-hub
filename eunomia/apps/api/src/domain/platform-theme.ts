/**
 * A platform's own look (white-label step 3, owner 2026-11-06):
 * `clients/<id>/theme.json` overrides the design tokens theme by theme,
 * token by token, for example `{"themes": {"classic": {"color": {"accent":
 * "#1f6f43"}}}}`. It is checked before it is used: only known tokens, each a
 * valid colour, size or font list (so a value can never carry other CSS),
 * and every colour pair a reader depends on at WCAG contrast. A theme that
 * fails is not applied: customers see the base theme, the developer view's
 * installation panel shows why. Read on each request, so an edited file
 * shows on the next page load.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import {
  checkPlatformTheme,
  type PlatformTheme,
  type Tokens,
} from "@eunomia/design-tokens/theme-check";
import { CLIENTS_DIR, installationId, shownPath } from "../shared/installation-paths.js";

const tokens = JSON.parse(
  readFileSync(
    createRequire(import.meta.url).resolve("@eunomia/design-tokens/tokens.json"),
    "utf8",
  ),
) as Tokens;

export interface InstallationTheme {
  /** The theme file, from the repository root; null when the platform has none. */
  file: string | null;
  passed: boolean;
  errors: string[];
  /** Per base theme, the CSS variables the platform changes; empty when it has none or it failed. */
  overrides: Record<string, Record<string, string>>;
  defaultTheme: string;
  /** The themes the platform offers: those it styled, or every theme when it styled none. */
  themes: string[];
}

const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

export function installationTheme(
  env: NodeJS.ProcessEnv = process.env,
  clientsDir: string = CLIENTS_DIR,
): InstallationTheme {
  const path = join(clientsDir, installationId(env), "theme.json");
  const shown = shownPath(path, resolve(clientsDir, ".."), env);
  const allThemes = Object.keys(tokens.themes);
  const none = { overrides: {}, defaultTheme: tokens.meta.defaultTheme, themes: allThemes };
  let file: PlatformTheme;
  try {
    file = JSON.parse(readFileSync(path, "utf8")) as PlatformTheme;
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    return missing
      ? { file: null, passed: true, errors: [], ...none }
      : { file: shown, passed: false, errors: [`${shown} is not valid JSON`], ...none };
  }
  const check = checkPlatformTheme(tokens, file);
  if (!check.passed) return { file: shown, passed: false, errors: check.errors, ...none };
  const overrides: InstallationTheme["overrides"] = {};
  for (const [theme, groups] of Object.entries(file.themes ?? {})) {
    overrides[theme] = Object.fromEntries(
      Object.entries(groups).flatMap(([group, values]) =>
        Object.entries(values).map(([key, value]) => [`--eunomia-${group}-${kebab(key)}`, value]),
      ),
    );
  }
  const styled = allThemes.filter((name) => Object.keys(overrides[name] ?? {}).length > 0);
  return {
    file: shown,
    passed: true,
    errors: [],
    overrides,
    defaultTheme: tokens.meta.defaultTheme,
    themes: styled.length > 0 ? styled : allThemes,
  };
}
