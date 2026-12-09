import { forwardToApi } from "../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/experiments`: list the experiments (GET) or start one (POST). */
const OPTIONS = { upstreamPath: "/v1/dev/experiments", label: "Dev experiments" };

export const GET = (request: Request) => forwardToApi(request, OPTIONS);
export const POST = (request: Request) => forwardToApi(request, OPTIONS);
