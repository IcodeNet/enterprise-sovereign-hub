/**
 * Where the browser tests' servers listen, shared by playwright.config.ts
 * (which starts them) and the tests that call the API from the page.
 *
 * Two pairs of servers run:
 * - the usual pair, with developer tools on (the default outside production);
 * - a second, small pair with developer tools off, as production runs by
 *   default. The web app reads its switch (NEXT_PUBLIC_EUNOMIA_DEV_TOOLS) only
 *   when it is built, so "off" needs its own web server; the API's switch
 *   (EUNOMIA_DEV_TOOLS) is read when it starts, so it needs its own API too.
 *   Only tests/playwright/dev-tools-off/ runs against this pair.
 *
 * Each port can be moved with its setting, for a machine where it is taken.
 */
export function readPort(envName: string, fallback: number): number {
  const raw = process.env[envName];
  if (raw === undefined) {
    return fallback;
  }

  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`${envName} must be an integer between 1 and 65535.`);
  }

  return port;
}

export const webPort = readPort("EUNOMIA_E2E_WEB_PORT", 3000);
export const apiPort = readPort("EUNOMIA_E2E_API_PORT", 8787);
export const webUrl = `http://127.0.0.1:${webPort}`;
export const apiUrl = `http://127.0.0.1:${apiPort}`;

export const devToolsOffWebPort = readPort("EUNOMIA_E2E_DEV_TOOLS_OFF_WEB_PORT", 3002);
export const devToolsOffApiPort = readPort("EUNOMIA_E2E_DEV_TOOLS_OFF_API_PORT", 8788);
export const devToolsOffWebUrl = `http://127.0.0.1:${devToolsOffWebPort}`;
export const devToolsOffApiUrl = `http://127.0.0.1:${devToolsOffApiPort}`;
