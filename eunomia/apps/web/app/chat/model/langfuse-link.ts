import { devToolsAllowed } from "./dev-tools";

/**
 * Links from the observability pane to Langfuse. They are a developer tool
 * (plan: "Developer tools versus the customer view"): on in development, off in
 * production unless NEXT_PUBLIC_EUNOMIA_DEV_TOOLS is "on", so a customer never
 * sees them. Langfuse stores each turn under its OpenTelemetry trace id, which
 * is our trace id without dashes (the API's toOtelTraceId).
 */
export interface LangfuseLinkSettings {
  nodeEnv: string | undefined;
  /** "on" or "off"; unset means on in development, off in production. */
  devTools?: string;
  baseUrl?: string;
  projectId?: string;
}

export interface LangfuseLinks {
  projectUrl: string;
  traceUrl(traceId: string): string;
  /** The whole conversation: Langfuse's session id is our conversation id. */
  sessionUrl(conversationId: string): string;
}

const LOCAL_LANGFUSE = "http://localhost:3001";
const LOCAL_PROJECT = "eunomia-demo";

export function langfuseLinks(settings: LangfuseLinkSettings): LangfuseLinks | null {
  if (!devToolsAllowed(settings)) return null;
  const base = (settings.baseUrl ?? LOCAL_LANGFUSE).replace(/\/+$/, "");
  const project = `${base}/project/${encodeURIComponent(settings.projectId ?? LOCAL_PROJECT)}`;
  const projectUrl = `${project}/traces`;
  return {
    projectUrl,
    traceUrl: (traceId) => `${projectUrl}/${traceId.replaceAll("-", "").toLowerCase()}`,
    sessionUrl: (conversationId) => `${project}/sessions/${encodeURIComponent(conversationId)}`,
  };
}

/** Read once at build time: Next.js inlines NEXT_PUBLIC_* only when written out in full. */
export const configuredLangfuseLinks = langfuseLinks({
  nodeEnv: process.env.NODE_ENV,
  devTools: process.env.NEXT_PUBLIC_EUNOMIA_DEV_TOOLS,
  baseUrl: process.env.NEXT_PUBLIC_EUNOMIA_LANGFUSE_URL,
  projectId: process.env.NEXT_PUBLIC_EUNOMIA_LANGFUSE_PROJECT_ID,
});
