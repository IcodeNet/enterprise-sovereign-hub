"use client";

import { useEffect, useState } from "react";
import styles from "../page.module.css";
import { useInstallationView } from "../model/installation";
import { applyTheme, offeredThemes, readStoredTheme, type ThemeName } from "../model/theme";

/**
 * Classic (light) or Teal (dark), beside the logo. The choice is saved in the
 * browser; the inline script in the root layout applies it before first paint,
 * so a reload never flashes the other theme. Only the themes this platform
 * offers; none at all when there is nothing to choose between.
 */
export function ThemeSwitch() {
  const [theme, setTheme] = useState<ThemeName>("classic");
  const installation = useInstallationView();
  const options = offeredThemes(installation.theme.themes);

  useEffect(() => {
    setTheme(readStoredTheme(window.localStorage));
  }, []);

  function choose(next: ThemeName) {
    setTheme(next);
    applyTheme(next, document.documentElement, window.localStorage);
  }

  if (!installation.loaded || options.length < 2) return null;

  return (
    <div className={styles.themeSwitch} role="radiogroup" aria-label="Colour theme">
      {options.map((option) => (
        <button
          key={option.name}
          type="button"
          role="radio"
          aria-checked={theme === option.name}
          className={styles.themeOption}
          onClick={() => choose(option.name)}
          data-testid={`theme-${option.name}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
