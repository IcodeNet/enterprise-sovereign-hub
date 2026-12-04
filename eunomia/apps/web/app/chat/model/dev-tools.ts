/**
 * Developer tools (plan: "Developer tools versus the customer view"): the
 * observability pane, "How it works", the model-mode picker, the profile and
 * token picker, the explanation and challenge views, and the Langfuse links.
 * (The turn rail's hover card is for customers too: owner decision 2026-11-04.) One setting per deployment allows them: on in
 * development, off in production, unless NEXT_PUBLIC_EUNOMIA_DEV_TOOLS says
 * "on" or "off". The customer preview turns them off on this page only, so
 * a developer sees exactly what production renders.
 */
export function devToolsAllowed(settings: {
  nodeEnv: string | undefined;
  devTools?: string;
}): boolean {
  return settings.devTools === undefined
    ? settings.nodeEnv !== "production"
    : settings.devTools === "on";
}

/** Read once at build time: Next.js inlines NEXT_PUBLIC_* only when written out in full. */
export const DEV_TOOLS_ALLOWED = devToolsAllowed({
  nodeEnv: process.env.NODE_ENV,
  devTools: process.env.NEXT_PUBLIC_EUNOMIA_DEV_TOOLS,
});

/** Shown only when allowed and not previewing the customer view. */
export function showDevTools(allowed: boolean, customerPreview: boolean): boolean {
  return allowed && !customerPreview;
}
