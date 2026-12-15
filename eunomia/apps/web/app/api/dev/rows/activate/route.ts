import { forwardToApi } from "../../../_lib/forward";

/** Same-origin pass-through to `/v1/dev/rows/activate`: make a draft eval row active. */
const OPTIONS = { upstreamPath: "/v1/dev/rows/activate", label: "Dev row activation" };
export const POST = (request: Request) => forwardToApi(request, OPTIONS);
