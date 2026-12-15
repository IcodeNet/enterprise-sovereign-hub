import { forwardToApi } from "../_lib/forward";

/** Same-origin pass-through to the API's goal route (`/v1/goal`): read, set or withdraw the signed-in customer's goal. */
const OPTIONS = { upstreamPath: "/v1/goal", label: "Goal" };

export const GET = (request: Request) => forwardToApi(request, OPTIONS);
export const PUT = (request: Request) => forwardToApi(request, OPTIONS);
export const DELETE = (request: Request) => forwardToApi(request, OPTIONS);
