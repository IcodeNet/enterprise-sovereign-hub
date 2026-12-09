/**
 * The one place that knows where the Eunomia API lives and how to talk to it.
 * Components and hooks call these helpers instead of building URLs and
 * Authorization headers by hand.
 */

export const apiBaseUrl = process.env.NEXT_PUBLIC_EUNOMIA_API_URL ?? "http://localhost:8787";

export const defaultToken =
  process.env.NEXT_PUBLIC_EUNOMIA_BEARER_TOKEN ??
  process.env.NEXT_PUBLIC_EUNOMIA_DEMO_TOKEN ??
  "demo-customer-001";

export const REALTIME_AUTH_ERROR = "Realtime stream auth failed. Check your bearer token.";

/**
 * How often we re-check a pending approval while the page is open: 15 s. The
 * browser tests set 2 s, because 15 s left a 25 s wait only 10 s of slack and
 * the reviewer test failed now and then under a full parallel run.
 */
export const APPROVAL_POLL_MS = Number(process.env.NEXT_PUBLIC_EUNOMIA_APPROVAL_POLL_MS) || 15_000;

export const ROUTES = {
  chat: "/api/chat",
  challenges: "/api/challenges",
  approval: (approvalId: string) => `/api/approvals/${approvalId}`,
  trace: (traceId: string) => `/api/traces/${traceId}`,
  realtimeStream: "/api/realtime/stream",
  models: "/api/models",
  goal: "/api/goal",
  feedback: "/api/feedback",
  writeConfirm: (writeId: string) => `/api/writes/${encodeURIComponent(writeId)}/confirm`,
  devQuestions: "/v1/dev/questions",
  devCustomerRecord: "/v1/dev/customer-record",
  devInstallation: "/v1/dev/installation",
  devLabels: "/v1/dev/labels",
  devExperiments: "/v1/dev/experiments",
  devReadiness: "/v1/dev/readiness",
  devScoredSets: "/v1/dev/scored-sets",
  devRows: "/v1/dev/rows",
  devErrorAnalysis: "/v1/dev/error-analysis",
  devFailureKinds: "/v1/dev/failure-kinds",
  installation: "/api/installation",
  profiles: "/api/profiles",
} as const;

export function apiUrl(path: string): string {
  if (path.startsWith("/api/")) {
    return path;
  }
  return `${apiBaseUrl}${path}`;
}

export function authHeaders(token: string, extra: Record<string, string> = {}) {
  return { Authorization: `Bearer ${token}`, ...extra };
}
