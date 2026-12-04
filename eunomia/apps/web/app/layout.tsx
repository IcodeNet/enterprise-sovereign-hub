import "@eunomia/design-tokens/theme.css";
import "@eunomia/design-tokens/controls.css";
import type { Metadata } from "next";
import { cache } from "react";
import { logoIconHref } from "./chat/model/platform-logo";
import { pageDescription, pageTitle, readPageInstallation } from "./chat/model/page-installation";
import { themeBootScript, themeCss } from "./chat/model/theme";

/** Every request: an edited theme file shows on the next page load, as the API promises. */
export const dynamic = "force-dynamic";

/** One read per page render, shared by the metadata and the layout. */
const pageInstallation = cache(() => readPageInstallation());

export async function generateMetadata(): Promise<Metadata> {
  const installation = await pageInstallation();
  if (!installation) return { title: "Assistant" };
  const { logo, theme } = installation;
  return {
    title: pageTitle(installation.branding),
    description: pageDescription(installation.branding),
    icons: { icon: (logo && theme && logoIconHref(logo, theme)) || "/eunomia-logo.svg" },
  };
}

/**
 * The boot script sets data-theme before React hydrates, so the server markup
 * and the browser can differ on that one attribute by design; hence
 * suppressHydrationWarning on <html>. The platform's theme comes with the
 * page, so the first paint is already in its colours; themeCss has dropped
 * anything but checked variable names and plain values.
 */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const installation = await pageInstallation();
  const theme = installation?.theme;
  const css = theme ? themeCss(theme) : "";
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript(theme?.themes) }} />
        {css ? <style id="installation-theme" dangerouslySetInnerHTML={{ __html: css }} /> : null}
      </head>
      <body
        style={{
          margin: 0,
          background: "var(--eunomia-color-canvas)",
          color: "var(--eunomia-color-text-primary)",
          fontFamily: "var(--eunomia-font-body)",
          /**
           * macOS renders app text antialiased; browsers default to subpixel,
           * which looks heavier and less native.
           */
          WebkitFontSmoothing: "antialiased",
          MozOsxFontSmoothing: "grayscale",
          textRendering: "optimizeLegibility",
        }}
      >
        {children}
      </body>
    </html>
  );
}
