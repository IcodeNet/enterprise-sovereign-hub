import { forwardToApi } from "../../_lib/forward";

/**
 * Same-origin pass-through to `/v1/dev/policy`: the Policy Studio, today's
 * rules, read only (reviewers only). It is also the staff page's staff check,
 * so with sign-in on its answer names who it was made for (`reportViewer`).
 */
const OPTIONS = { upstreamPath: "/v1/dev/policy", label: "Dev policy", reportViewer: true };
export const GET = (request: Request) => forwardToApi(request, OPTIONS);
