import { forwardToApi } from "../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/questions`: the developer tools' question sets (developer tools only). */
const OPTIONS = { upstreamPath: "/v1/dev/questions", label: "Dev questions" };
export const GET = (request: Request) => forwardToApi(request, OPTIONS);
