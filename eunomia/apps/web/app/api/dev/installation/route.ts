import { forwardToApi } from "../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/installation`: which installation is being served and how each part is set up. */
const OPTIONS = { upstreamPath: "/v1/dev/installation", label: "Dev installation" };
export const GET = (request: Request) => forwardToApi(request, OPTIONS);
