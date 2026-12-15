import { forwardToApi } from "../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/error-analysis`: labelled turns that went wrong, with the failure kind a person put them in. */
const OPTIONS = { upstreamPath: "/v1/dev/error-analysis", label: "Dev error analysis" };
export const GET = (request: Request) => forwardToApi(request, OPTIONS);
