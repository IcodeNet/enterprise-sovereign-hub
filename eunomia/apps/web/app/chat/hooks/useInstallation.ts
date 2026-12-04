import { useEffect, useState } from "react";
import { apiUrl, ROUTES } from "../model/api";
import { NEUTRAL_INSTALLATION, type InstallationView } from "../model/installation";
import { themeCss } from "../model/theme";

const THEME_STYLE_ID = "installation-theme";

/**
 * The platform's look, in the style element the server rendered with the
 * page (or a new one, if the server could not read it); never added twice.
 */
function applyTheme(css: string): void {
  let style = document.getElementById(THEME_STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = THEME_STYLE_ID;
    document.head.append(style);
  }
  style.textContent = css;
}

/** The installation this app serves, read once; the neutral defaults while loading or if it cannot be read. */
export function useInstallation(): InstallationView {
  const [view, setView] = useState<InstallationView>(NEUTRAL_INSTALLATION);
  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl(ROUTES.installation))
      .then(async (response) =>
        response.ok ? ((await response.json()) as Omit<InstallationView, "loaded">) : null,
      )
      .then((body) => {
        if (cancelled || !body) return;
        // An older API sends no locale: keep the core's.
        setView({ ...body, locale: body.locale ?? NEUTRAL_INSTALLATION.locale, loaded: true });
        if (body.theme) applyTheme(themeCss(body.theme));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return view;
}
