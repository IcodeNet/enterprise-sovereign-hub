import { forwardToApi } from "../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/failure-kinds`: make a failure kind (a name and what belongs in it). */
const OPTIONS = { upstreamPath: "/v1/dev/failure-kinds", label: "Dev failure kind" };
export const POST = (request: Request) => forwardToApi(request, OPTIONS);
