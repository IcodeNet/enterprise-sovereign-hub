import { forwardToApi } from "../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/scored-sets`: the installation's scored datasets (no held-out wording). */
const OPTIONS = { upstreamPath: "/v1/dev/scored-sets", label: "Dev scored sets" };
export const GET = (request: Request) => forwardToApi(request, OPTIONS);
