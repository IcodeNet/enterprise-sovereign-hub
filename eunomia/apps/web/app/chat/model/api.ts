/**
 * The one place that names the web server's own routes (`/api/...`) and builds
 * the Authorization header. The browser never calls the Eunomia API's own
 * address: every call goes through a route under `app/api`, which passes it on
 * (docs/decisions/0003-web-sign-in-through-the-provider.md, step 1).
 * Components and hooks use these helpers instead of building URLs and headers
 * by hand.
 */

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
  /** A reviewer's decision on one approval, and a challenge's new status (the reviewer queue). */
  approvalDecision: (approvalId: string) =>
    `/api/approvals/${encodeURIComponent(approvalId)}/decision`,
  challengeStatus: (challengeId: string) =>
    `/api/challenges/${encodeURIComponent(challengeId)}/status`,
  trace: (traceId: string) => `/api/traces/${traceId}`,
  realtimeStream: "/api/realtime/stream",
  models: "/api/models",
  goal: "/api/goal",
  feedback: "/api/feedback",
  writeConfirm: (writeId: string) => `/api/writes/${encodeURIComponent(writeId)}/confirm`,
  devQuestions: "/api/dev/questions",
  devCustomerRecord: "/api/dev/customer-record",
  devInstallation: "/api/dev/installation",
  devPolicy: "/api/dev/policy",
  devSettings: "/api/dev/settings",
  devPartners: "/api/dev/partners",
  devReviewQueue: "/api/dev/review-queue",
  devLabels: "/api/dev/labels",
  devExperiments: "/api/dev/experiments",
  devReadiness: "/api/dev/readiness",
  devScoredSets: "/api/dev/scored-sets",
  devRows: "/api/dev/rows",
  devRowsActivate: "/api/dev/rows/activate",
  devFailureKindsAssign: "/api/dev/failure-kinds/assign",
  devErrorAnalysis: "/api/dev/error-analysis",
  devFailureKinds: "/api/dev/failure-kinds",
  /** One experiment, and the runs under it. Ids are encoded so they cannot change the path. */
  devExperiment: (experimentId: string) =>
    `/api/dev/experiments/${encodeURIComponent(experimentId)}`,
  devRuns: (experimentId: string) =>
    `/api/dev/experiments/${encodeURIComponent(experimentId)}/runs`,
  devRunTurns: (experimentId: string, runId: string) =>
    `/api/dev/experiments/${encodeURIComponent(experimentId)}/runs/${encodeURIComponent(runId)}/turns`,
  devRunSets: (experimentId: string, runId: string) =>
    `/api/dev/experiments/${encodeURIComponent(experimentId)}/runs/${encodeURIComponent(runId)}/sets`,
  devRunProgress: (experimentId: string, runId: string) =>
    `/api/dev/experiments/${encodeURIComponent(experimentId)}/runs/${encodeURIComponent(runId)}/progress`,
  installation: "/api/installation",
  profiles: "/api/profiles",
} as const;

export function authHeaders(token: string, extra: Record<string, string> = {}) {
  return { Authorization: `Bearer ${token}`, ...extra };
}
