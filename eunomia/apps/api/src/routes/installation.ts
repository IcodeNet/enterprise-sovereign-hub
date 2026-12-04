/**
 * What the web app needs to look like this installation
 * (docs/installation-extraction.md, fix 1): which domain and platform it is,
 * the resolved branding (the domain's defaults with the platform's
 * overrides) and the domain's features. Public: it holds no customer data
 * and is needed before sign-in.
 */
import type { FastifyInstance } from "fastify";
import { assistantProfileFromEnv } from "../agent/assistant-profile.js";
import {
  domainPack,
  installationBranding,
  installationLocale,
  installationSettings,
} from "../domain/domain-pack.js";
import { installationLogo } from "../domain/platform-logo.js";
import { installationTheme } from "../domain/platform-theme.js";

export function registerInstallationRoutes(app: FastifyInstance): void {
  app.get("/v1/installation", async () => {
    const settings = installationSettings();
    const profile = assistantProfileFromEnv();
    return {
      installation: settings.installation,
      domain: settings.domain,
      branding: {
        ...installationBranding(),
        // Deployment settings still win until they move into the instance file (fix 3).
        assistantName: profile.name,
        platformName: profile.platform,
      },
      features: domainPack(settings.domain).features,
      // How the screen writes times and sums (fix 8): only values that passed their check.
      locale: installationLocale().locale,
      // Only a theme that passed its check; the panel in the developer view says why one did not.
      theme: (({ overrides, defaultTheme, themes }) => ({ overrides, defaultTheme, themes }))(
        installationTheme(),
      ),
      // Null: the built-in mark (no logo of its own, or one that failed its check).
      logo: installationLogo().logo,
    };
  });
}
