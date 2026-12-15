import { forwardToApi } from "../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/customer-record`: everything the platform holds about the signed-in customer, for the developer view. */
const OPTIONS = { upstreamPath: "/v1/dev/customer-record", label: "Dev customer record" };
export const GET = (request: Request) => forwardToApi(request, OPTIONS);
