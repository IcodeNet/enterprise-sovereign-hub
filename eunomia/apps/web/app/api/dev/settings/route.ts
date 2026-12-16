import { forwardToApi } from "../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/settings`: the Settings panel, the settings in force, read only (reviewers only). */
const OPTIONS = { upstreamPath: "/v1/dev/settings", label: "Dev settings" };
export const GET = (request: Request) => forwardToApi(request, OPTIONS);
