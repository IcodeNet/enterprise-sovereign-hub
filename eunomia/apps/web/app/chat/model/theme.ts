/**
 * Theme choice rules. The names match the theme blocks the design-token
 * package generates (`[data-theme="classic"]`, `[data-theme="teal"]`).
 */
export type ThemeName = "classic" | "teal";

export const THEMES: ReadonlyArray<{ name: ThemeName; label: string }> = [
  { name: "classic", label: "Classic" },
  { name: "teal", label: "Teal" },
];

export const DEFAULT_THEME: ThemeName = "classic";
export const THEME_STORAGE_KEY = "eunomia-theme";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

function isThemeName(value: unknown): value is ThemeName {
  return THEMES.some((theme) => theme.name === value);
}

/** A stored value that is missing, unknown or unreadable falls back to the default. */
export function readStoredTheme(storage: Storage): ThemeName {
  try {
    const stored = storage.getItem(THEME_STORAGE_KEY);
    return isThemeName(stored) ? stored : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function applyTheme(theme: ThemeName, root: HTMLElement, storage: Storage): void {
  root.dataset.theme = theme;
  try {
    storage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Private browsing can refuse storage; the theme still applies for this visit.
  }
}

/** The platform's look as GET /v1/installation serves it. */
export type ThemeView = {
  /** Per base theme, the CSS variables the platform changes (checked by the API). */
  overrides: Record<string, Record<string, string>>;
  defaultTheme: string;
  /** The themes this platform offers: the ones it has styled, or every theme if it styled none. */
  themes: string[];
};

/**
 * The themes the switch may offer. A platform that styled only one must not
 * be shown another in the base brand's colours; names this app does not know
 * are dropped, and a missing or empty list means every theme.
 */
export function offeredThemes(names: readonly string[] | undefined): typeof THEMES {
  const known = THEMES.filter((theme) => names?.includes(theme.name));
  return known.length > 0 ? known : THEMES;
}

/** Only CSS variable names the design tokens produce, and values with no CSS of their own. */
const SAFE_NAME = /^--eunomia-[a-z-]+$/;
const SAFE_VALUE = /^[A-Za-z0-9 #,"'.%-]+$/;

/**
 * The platform's theme as a style sheet that wins over the base theme
 * (`:root[data-theme=...]` outranks theme.css's `[data-theme=...]`); the
 * default theme also covers a page that has no theme chosen yet. The API
 * has checked every value; anything unexpected is still dropped here.
 */
export function themeCss(theme: ThemeView): string {
  return Object.entries(theme.overrides)
    .map(([name, variables]) => {
      const declarations = Object.entries(variables)
        .filter(([key, value]) => SAFE_NAME.test(key) && SAFE_VALUE.test(value))
        .map(([key, value]) => `  ${key}: ${value};`);
      if (declarations.length === 0 || !/^[a-z]+$/.test(name)) return "";
      const selector =
        name === theme.defaultTheme
          ? `:root:not([data-theme]),\n:root[data-theme="${name}"]`
          : `:root[data-theme="${name}"]`;
      return `${selector} {\n${declarations.join("\n")}\n}\n`;
    })
    .join("");
}

/**
 * Runs inline in <head> before first paint. It must stay self-contained (no
 * imports), because it is sent as a plain string, not as part of the bundle.
 * A saved theme the platform does not offer is ignored; a platform that does
 * not offer the default theme starts on the first one it does.
 */
export function themeBootScript(offered: readonly string[] | undefined): string {
  const names = offeredThemes(offered).map((theme) => theme.name);
  return `(function(){var o=${JSON.stringify(names)},r=document.documentElement,t=null;try{t=localStorage.getItem(${JSON.stringify(
    THEME_STORAGE_KEY,
  )});}catch(e){}if(o.indexOf(t)>-1){r.dataset.theme=t;}else if(o.indexOf(${JSON.stringify(
    DEFAULT_THEME,
  )})<0){r.dataset.theme=o[0];}})();`;
}
