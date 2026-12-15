import { forwardToApi } from "../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/readiness`: how much of the installation's question sets is labelled. */
const OPTIONS = { upstreamPath: "/v1/dev/readiness", label: "Dev readiness" };
export const GET = (request: Request) => forwardToApi(request, OPTIONS);
