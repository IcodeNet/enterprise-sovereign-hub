import type { PlatformLogo } from "./platform-logo";
import type { ThemeView } from "./theme";

/** What the page needs from GET /v1/installation before its first paint. */
export type PageInstallation = {
  branding: { assistantName: string; platformName: string; role: string };
  theme?: ThemeView;
  /** Null: the installation uses the built-in mark. */
  logo?: PlatformLogo | null;
};

/** The API's own address for the installation. The web server reads it directly while rendering; the browser goes through `ROUTES.installation` (`/api/installation`). */
const UPSTREAM_INSTALLATION_PATH = "/v1/installation";

/** The page waits this long at most; after that it renders and the browser reads the theme itself. */
const PAGE_READ_TIMEOUT_MS = 1_000;

/**
 * The installation as the web server reads it, while rendering the page, so
 * the first paint already has the platform's colours (they used to show only
 * after the browser's own request answered). Null when the API cannot be
 * reached: the page still renders, on the base theme.
 */
export async function readPageInstallation(
  fetchImpl: typeof fetch = fetch,
  env: Record<string, string | undefined> = process.env,
): Promise<PageInstallation | null> {
  const base = env.EUNOMIA_API_URL ?? env.NEXT_PUBLIC_EUNOMIA_API_URL ?? "http://localhost:8787";
  try {
    const response = await fetchImpl(`${base}${UPSTREAM_INSTALLATION_PATH}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(PAGE_READ_TIMEOUT_MS),
    });
    return response.ok ? ((await response.json()) as PageInstallation) : null;
  } catch {
    return null;
  }
}

export function pageTitle(branding: { assistantName: string; platformName: string }): string {
  const { assistantName, platformName } = branding;
  return platformName ? `${assistantName} · ${platformName}` : assistantName;
}

export function pageDescription(branding: PageInstallation["branding"]): string {
  const { assistantName, platformName, role } = branding;
  return `${assistantName}, ${role}${platformName ? ` for ${platformName}` : ""}.`;
}
