import { forwardToApi } from "../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/partners`: the partner and key list, read only (reviewers only). */
const OPTIONS = { upstreamPath: "/v1/dev/partners", label: "Dev partners" };
export const GET = (request: Request) => forwardToApi(request, OPTIONS);
