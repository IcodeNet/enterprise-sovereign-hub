import { createContext, useContext } from "react";
import type { PlatformLogo } from "./platform-logo";
import { UK_LOCALE, type ScreenLocale } from "./locale";
import type { ThemeView } from "./theme";

/**
 * Which platform and domain this web app serves, and how it should look
 * (docs/installation-extraction.md, fix 1): read once from the API's
 * GET /v1/installation. Until it arrives, the neutral defaults below, never
 * one platform's wording.
 */
export type InstallationView = {
  installation: string;
  domain: string;
  branding: {
    assistantName: string;
    platformName: string;
    role: string;
    eyebrow: string;
    tagline: string;
    /** Null: the web app's own welcome for the domain (savings: the customer's balance). */
    welcome: string | null;
    starterQuestions: string[];
  };
  features: { goals: boolean; suggestions: "agent" | "starters" };
  /** The platform's look: per base theme, the CSS variables it changes (checked by the API). */
  theme: ThemeView;
  /** The platform's own mark as checked shapes; null for the built-in mark. */
  logo: PlatformLogo | null;
  /** How the screen writes times (fix 8); the core's UK default until the API answers. */
  locale: ScreenLocale;
  /** False until the API has answered. */
  loaded: boolean;
};

export const NEUTRAL_INSTALLATION: InstallationView = {
  installation: "",
  domain: "",
  branding: {
    assistantName: "Eunomia",
    platformName: "",
    role: "",
    eyebrow: "",
    tagline: "",
    welcome: null,
    starterQuestions: [],
  },
  features: { goals: false, suggestions: "agent" },
  theme: { overrides: {}, defaultTheme: "classic", themes: ["classic", "teal"] },
  logo: null,
  locale: UK_LOCALE,
  loaded: false,
};

export const InstallationContext = createContext<InstallationView>(NEUTRAL_INSTALLATION);

export function useInstallationView(): InstallationView {
  return useContext(InstallationContext);
}

/** The starter questions as pills, when the domain uses them instead of the agent's own. */
export function starterPrompts(view: InstallationView) {
  return view.branding.starterQuestions.map((question, index) => ({
    id: `starter-${index}`,
    label: question,
    prompt: question,
  }));
}
