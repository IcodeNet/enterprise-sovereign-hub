/**
 * Developer tools on the server (plan, "Developer tools versus the customer
 * view"; roadmap 18): off means off on the server too. When off, the routes
 * that feed them (trace JSON, the live event stream, the model list) do not
 * exist, and chat replies leave out the developer-only fields (stage timings
 * and model calls, the explanation, classifier internals). The same rule as
 * the web app: on outside production, off in production, unless
 * EUNOMIA_DEV_TOOLS says "on" or "off" (a showcase deployment turns it on).
 */
export function devToolsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const setting = (env.EUNOMIA_DEV_TOOLS ?? "").trim().toLowerCase();
  if (setting === "on") return true;
  if (setting === "off") return false;
  return env.NODE_ENV !== "production";
}
