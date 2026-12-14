import { forwardToApi } from "../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/policy`: the Policy Studio, today's rules, read only (reviewers only). */
const OPTIONS = { upstreamPath: "/v1/dev/policy", label: "Dev policy" };
export const GET = (request: Request) => forwardToApi(request, OPTIONS);
